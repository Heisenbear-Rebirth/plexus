import { accountQuotaBlocked } from './quota-state.mjs';
export const POLICY_DEFAULTS = { codex: { softPercent: 40, hardPercent: 55 }, claude: { softPercent: 50, hardPercent: 80 }, opencode: { softPercent: 50, hardPercent: 80 } };
export function validatePolicy(policy) {
  const { softPercent: soft, hardPercent: hard } = policy;
  if (typeof soft !== 'number' || typeof hard !== 'number' || !Number.isFinite(soft) || !Number.isFinite(hard)
    || !(0 < soft && soft < hard && hard < 100)) throw new Error('阈值必须满足 0 < 空闲阈值 < 强停阈值 < 100。');
  if (typeof policy.enabled !== 'boolean') throw new Error('自动管理开关必须是布尔值。');
  return policy;
}
// A settings read waits until background work ends, so while a task runs the
// session is not "syncing": say what it is waiting for. A Claude wrapper from
// before ambientTasks counts an Artifact comment watch as a task that never
// ends; only reopening the panel loads the fix.
export function selectionWaitReason(runtime, client = runtime?.client) {
  if (!(runtime?.backgroundTasks > 0)) return null;
  return client === 'claude' && runtime.capabilities?.ambientTasks !== true
    ? '会话还有没结束的后台任务，要等它结束才能核对模型设置。如果这个会话开着 Artifact 评论的自动回复，当前的接入程序会一直把它当成后台任务：请重开这个 Claude 面板加载修复。'
    : '会话还有没结束的后台任务（后台命令或子 agent），要等它结束才能核对模型设置。';
}
export function evaluatePolicy({ policy, runtime, usage, cycle, lastCycle } = {}) {
  const decision = (action, reason, extra = {}) => ({ action, reason, ...extra });
  if (runtime?.quotaRestart?.pending) return decision('wait_quota', runtime.quotaRestart.reason);
  if (runtime?.quota || runtime?.activity === 'quota_limited') return decision('wait_quota', '因额度不足中断，等待额度恢复；暂停上下文压缩。');
  if (accountQuotaBlocked(runtime)) return decision('wait_quota', 'Codex 账户额度不足；后台每分钟查询，暂不启动新维护或投递排队消息。');
  if (runtime?.requiresReopen) return decision('disabled', runtime.detail);
  if (runtime?.maintenanceNote) return decision('disabled', runtime.maintenanceNote);
  if (runtime?.selectionPending) return decision('wait', selectionWaitReason(runtime, policy?.session?.client) || '正在同步当前模型、思考强度或权限设置。');
  if (runtime?.capabilities?.automaticMaintenance === false || policy?.session?.client === 'opencode' && runtime?.capabilities?.automaticMaintenance !== true)
    return decision('disabled', '原生维护能力尚未就绪，请加载新版插件并刷新状态。');
  if (!policy?.enabled) return decision('disabled', '此会话未启用自动管理。');
  if (cycle) return decision('maintenance', '正在进行上下文维护。');
  if (!runtime?.connected || !['idle', 'running', 'waiting_permission', 'waiting_input'].includes(runtime.activity)) return decision('wait', '等待可用的原生活动状态。');
  const cancelledTurn = lastCycle?.state === 'cancelled' && lastCycle.cancelledDuringTurn;
  if (cancelledTurn && runtime.activity !== 'idle' && cancelledTurn.instanceId === runtime.instanceId && cancelledTurn.turnId === runtime.activeTurnId)
    return decision('wait', '旧维护已结束，当前回复完成后再评估新维护。');
  if (!usage || !Number.isFinite(usage.usedTokens) || !(usage.contextWindowTokens > 0)) return decision('wait', '上下文用量或模型容量未知。');
  if (usage.historyChangedAfterMeasurement && !(policy?.session?.client === 'opencode' && usage.maintenanceMeasurementValid)) return decision('wait', '等待本轮新的上下文统计。');
  if (policy?.session?.client === 'opencode' && (runtime.pendingRequests || runtime.queuedNativeInputs || runtime.subagentHistoryPresent || runtime.reverted))
    return decision('wait', '等待原生权限、输入、子任务或回滚状态处理完成。');
  const percent = usage.usedTokens * 100 / usage.contextWindowTokens;
  const active = runtime.activity !== 'idle';
  if (percent < policy.softPercent) return decision('monitor', '低于空闲阈值。', { percent });
  if (lastCycle && lastCycle.contextEpoch === usage.contextEpoch && lastCycle.state === 'completed'
    && lastCycle.triggerRuntime?.instanceId === runtime.instanceId) return decision('attention', '本轮上下文已维护，等待新的压缩周期或业务进展。', { percent });
  if (lastCycle?.restoreOverThreshold && lastCycle.policy?.revision === policy.revision) return decision('attention', '恢复后仍超阈值，需要缩短交付文档或调整策略。', { percent });
  if (percent >= policy.hardPercent) return decision('trigger', '达到强停阈值。', { trigger: 'hard', wasWorkingAtTrigger: active, percent });
  if (active) return decision('monitor', '达到空闲阈值，当前任务继续；空闲后重新判断。', { percent });
  return decision('trigger', '空闲且达到空闲阈值。', { trigger: 'soft', wasWorkingAtTrigger: false, percent });
}
