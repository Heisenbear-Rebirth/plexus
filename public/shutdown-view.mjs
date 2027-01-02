// What the page, the countdown window and a phone say about turning the
// computer off. The service adds it to every status it gives out.
const SOURCES = { work: '所有任务都已结束。', phone: '配对过的设备发来了关机请求。', computer: '你在电脑上选择了关机。' };
export function shutdownView(s) {
  const open = s.apps.filter(a => !['closed', 'background', 'system'].includes(a.state)).map(a => a.name);
  switch (s.phase) {
    case 'opening': return { title: '准备关机', detail: '正在电脑上显示提示…' };
    case 'asking': return { title: '电脑即将关机', detail: SOURCES[s.source] ?? '' };
    case 'closing': return { title: '正在退出应用', detail: open.length ? `正在等 ${open.join('、')} 退出。` : s.apps.length ? '应用都已退出，接着退出 Plexus。' : '正在正常关闭各应用的窗口。' };
    case 'leaving': return { title: '正在关机', detail: '应用都已退出，电脑马上关闭。' };
  }
  if (s.result) return { title: '电脑没有关机', detail: s.result.text, warn: true };
  if (!s.afterWork) return { title: '', detail: '' };
  const named = s.busy.slice(0, 3).map(b => `“${b.name}”${b.why}`).join('，');
  return { title: '任务结束后关机', detail: s.busy.length ? `${named}${s.busy.length > 3 ? `，等 ${s.busy.length} 个会话` : ''}。` : '没有任务在执行，两分钟内没有新任务就开始倒计时。' };
}
