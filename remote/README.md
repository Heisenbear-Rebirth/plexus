# Plexus 远程控制

在手机上查看和操作这台电脑上的 Claude Code 会话。由三部分组成：

| 部分 | 位置 | 作用 |
| --- | --- | --- |
| 中继 | `relay/`（Go） | 部署在服务器上，转发手机和电脑之间的加密消息。 |
| 电脑端 | `../src/remote/` | 随 Plexus 运行，主动连到中继，执行手机发来的固定几种操作。 |
| 手机应用 | `app/`（Flutter） | 目前面向 Android。 |

中继看不到对话内容，也不能伪造指令：手机和电脑之间另有端到端加密，密钥只在扫码配对时交换。细节见 [PROTOCOL.md](PROTOCOL.md)。

## 使用

1. 管理员按下文部署中继，并为你添加用户。
2. 在电脑的 Plexus 里打开“设置 → 远程控制”，打开开关，填写域名、用户名和密码。
3. 点“配对新手机”，用手机应用扫描二维码，输入同一个账号的密码。

已经打开的 Claude 面板需要重开一次，手机才能操作；重开之前只能查看。手机丢失时，在电脑的同一页移除它，立即生效。

## 部署中继

需要：一个指向服务器的域名、Docker，以及服务器上已有的 Caddy（负责 HTTPS 证书）。

1. 在开发机上编译（需要 Go 1.26 或更高版本）：`sh deploy/build.sh`。服务器上不编译，不占用服务器资源。
2. 把 `deploy/` 目录复制到服务器，例如 `/opt/plexus-relay`。
3. 首次部署时，让容器内的用户能写入套接字目录：`mkdir -p run && chown 65532:65532 run`。
4. 启动：`docker compose up -d --build`。
5. 把 `Caddyfile.example` 的内容加入服务器的 Caddyfile，改成实际的域名和路径，重新加载 Caddy。

容器没有网络（`network_mode: none`），不开放任何端口，只能通过 `run/relay.sock` 访问。

### Caddy 在容器里

改用 `docker-compose.network.yml`，不需要改动 Caddy 容器：

1. 把它复制到服务器，命名为 `docker-compose.yml`。上面第 3 步不需要。
2. 同目录新建 `.env`，写 `PROXY_NETWORK=`（Caddy 所在的 Docker 网络）和 `PROXY_HOST=`（Caddy 的容器名）。
3. 启动后，Caddyfile 里写 `reverse_proxy plexus-relay:8080`。

中继不向宿主机发布端口。同一网络里的其他容器虽然能连到它的端口，但中继只接受 `PROXY_HOST` 的连接，其余一律返回 403。

### 域名

- 只需要一条指向服务器的 A 记录。
- 使用 Cloudflare 时选“仅 DNS”（灰色云朵）。经过它的代理时，中继看到的来源是 Cloudflare 的地址，封禁会误伤正常用户。

### 资源占用

镜像里只有一个约 7 MB 的程序，没有操作系统和运行时。

| | 空闲 | 40 个登录同时进来时的峰值 |
| --- | --- | --- |
| 旧版（Node，未发布） | 54 MB | 133 MB |
| 现在（Go） | 约 16 MB | 约 33 MB |

以上在 Windows 开发机上直接运行程序测得。在 Linux 服务器的容器里，没有连接时实测约 9 MB。两个 compose 文件都把上限设为内存 48 MB、半个 CPU 核、日志 1 MB。

## 管理用户

没有注册页面，用户只能在服务器上添加。改动立即生效，不需要重启。

```
docker compose exec relay /plexus-relay user add 用户名
docker compose exec relay /plexus-relay user list
docker compose exec relay /plexus-relay user passwd 用户名
docker compose exec relay /plexus-relay user logout 用户名
docker compose exec relay /plexus-relay user remove 用户名
```

- 用户名为 3 到 32 位的小写字母、数字、`_`、`-`，以字母开头。密码至少 12 位。
- 改密码、`logout` 和删除用户会使该用户的所有登录失效，正在使用的连接在几秒内断开。
- 不同用户互相看不到对方的电脑，也连不上。

## 防止滥用

- 同一地址 10 分钟内登录失败 10 次，封禁 15 分钟。再犯时每次翻倍，最长 24 小时。
- 没有登录就反复访问的地址，10 分钟内 60 次后同样封禁。
- 同一用户名 10 分钟内失败 20 次，锁定 15 分钟，期间不能新登录，防止多个地址轮流猜一个账号。
- 只统计失败的请求。已经登录的手机和电脑不受封禁和锁定影响，即使和被封禁的人共用同一个出口地址。
- 使用中的登录会自动延期；连续 30 天不用才需要重新登录。
- 用户名不存在和密码错误的返回内容相同，计算量也相同。
- 封禁记录在内存里，重启后清空。

## 数据

数据卷 `relay-data` 里有两个文件：`users.json`（密码的 Argon2id 摘要）和 `sessions.json`（登录令牌的摘要）。摘要不能直接用来登录，但仍应妥善保管备份。
