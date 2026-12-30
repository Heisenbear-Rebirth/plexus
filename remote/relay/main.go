// Command plexus-relay carries encrypted traffic between a phone and the
// computer running Plexus. Accounts exist only because an operator created
// them with this command; there is no sign-up.
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"golang.org/x/term"
)

const usage = `用法：
  plexus-relay user add <用户名>       新建用户，按提示输入密码
  plexus-relay user passwd <用户名>    改密码，并使该用户的所有登录失效
  plexus-relay user logout <用户名>    只使该用户的所有登录失效
  plexus-relay user remove <用户名>    删除用户，并使其所有登录失效
  plexus-relay user list               列出用户
  plexus-relay serve [-listen 地址] [-trust-proxy | -proxy 主机名]

serve 的地址可以是 127.0.0.1:8080，或 unix:/run/plexus/relay.sock。
只有反向代理能访问该地址时，才使用 -trust-proxy。
其他容器也能访问时，用 -proxy 写明反向代理的主机名，其余来源一律拒绝。
数据目录由环境变量 PLEXUS_RELAY_DATA 指定，默认 ./relay-data。
账号改动会立即生效，不需要重启。`

func main() {
	directory := os.Getenv("PLEXUS_RELAY_DATA")
	if directory == "" {
		directory = "relay-data"
	}
	if err := run(os.Args[1:], directory, os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string, directory string, in io.Reader, out io.Writer) error {
	if len(args) >= 2 && args[0] == "user" {
		return manageUsers(args[1:], directory, in, out)
	}
	if len(args) >= 1 && args[0] == "serve" {
		return serve(args[1:], directory, out)
	}
	fmt.Fprintln(out, usage)
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		return nil
	}
	return errors.New("不认识这个命令。")
}

func manageUsers(args []string, directory string, in io.Reader, out io.Writer) error {
	users, err := openUsers(directory)
	if err != nil {
		return err
	}
	command, name := args[0], ""
	if len(args) > 1 {
		name = strings.ToLower(args[1]) // As logins read it.
	}
	if command != "list" && name == "" {
		return errors.New("缺少用户名。")
	}
	switch command {
	case "list":
		for _, name := range users.names() {
			fmt.Fprintln(out, name)
		}
		return nil
	case "add", "passwd":
		if _, exists := users.get(name); exists == (command == "add") {
			if exists {
				return errors.New("该用户已存在。")
			}
			return errors.New("没有这个用户。")
		}
		password, err := readPassword(in, out)
		if err != nil {
			return err
		}
		if command == "add" {
			if err := users.add(name, password); err != nil {
				return err
			}
			fmt.Fprintf(out, "已添加用户 %s。\n", name)
			return nil
		}
		if err := users.setPassword(name, password); err != nil {
			return err
		}
		fmt.Fprintf(out, "已更改 %s 的密码，该用户的登录已全部失效。\n", name)
		return nil
	case "logout":
		if err := users.endLogins(name); err != nil {
			return err
		}
		fmt.Fprintf(out, "%s 的登录已全部失效。\n", name)
		return nil
	case "remove":
		if err := users.remove(name); err != nil {
			return err
		}
		fmt.Fprintf(out, "已删除用户 %s，其登录已全部失效。\n", name)
		return nil
	}
	return errors.New("不认识这个命令。")
}

// readPassword asks twice without echo on a terminal. Otherwise it takes one line.
func readPassword(in io.Reader, out io.Writer) (string, error) {
	if file, ok := in.(*os.File); ok && term.IsTerminal(int(file.Fd())) {
		fmt.Fprint(out, "密码：")
		first, err := term.ReadPassword(int(file.Fd()))
		fmt.Fprintln(out)
		if err != nil {
			return "", err
		}
		fmt.Fprint(out, "再输入一次：")
		second, err := term.ReadPassword(int(file.Fd()))
		fmt.Fprintln(out)
		if err != nil {
			return "", err
		}
		if string(first) != string(second) {
			return "", errors.New("两次输入的密码不一致。")
		}
		return string(first), nil
	}
	line, err := bufio.NewReader(in).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	return strings.TrimRight(line, "\r\n"), nil
}

func serve(args []string, directory string, out io.Writer) error {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(out)
	address := flags.String("listen", "127.0.0.1:8080", "监听地址")
	trustProxy := flags.Bool("trust-proxy", false, "用反向代理给出的地址识别来源")
	proxy := flags.String("proxy", "", "只接受这个主机名的反向代理，并用它给出的地址识别来源")
	if err := flags.Parse(args); err != nil {
		return err
	}
	relay, err := newRelay(directory, *trustProxy || *proxy != "", time.Now)
	if err != nil {
		return err
	}
	if *proxy != "" {
		relay.proxy = newProxyPeer(*proxy)
	}
	listener, err := listen(*address)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go relay.watchLogins(ctx, 5*time.Second)
	server := &http.Server{Handler: relay, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 15 * time.Second,
		IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8 << 10}
	go func() {
		<-ctx.Done()
		closing, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = server.Shutdown(closing)
	}()
	fmt.Fprintf(out, "中继已启动：%s\n", *address)
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func listen(address string) (net.Listener, error) {
	path, isSocket := strings.CutPrefix(address, "unix:")
	if !isSocket {
		return net.Listen("tcp", address)
	}
	// A socket file left by an earlier run would block the new one.
	if info, err := os.Stat(path); err == nil && info.Mode()&os.ModeSocket != 0 {
		_ = os.Remove(path)
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	// The proxy runs as another user. The directory decides who can reach the socket.
	return listener, os.Chmod(path, 0o666)
}
