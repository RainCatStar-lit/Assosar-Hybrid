'use strict';

const output = document.getElementById('output');
const input = document.getElementById('command');
const busy = document.getElementById('busy');
const probe = {
  account: document.getElementById('probe-account'),
  password: document.getElementById('probe-password'),
  status: document.getElementById('probe-status'),
  buttons: [...document.querySelectorAll('#login-probe button')]
};
const history = [];
let historyIndex = 0;
let draft = '';
let running = false;
let probeRunning = false;
const MAX_LINES = 1200;

function hasSelection() {
  const selection = window.getSelection();
  return Boolean(selection && String(selection).length > 0);
}

function hasOutputSelection() {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.anchorNode && output.contains(selection.anchorNode));
}

function appendLine(text, className = 'line') {
  const line = document.createElement('div');
  line.className = className;
  line.textContent = String(text ?? '');
  output.append(line);
  while (output.childElementCount > MAX_LINES) output.firstElementChild.remove();
  if (!hasOutputSelection()) output.scrollTop = output.scrollHeight;
}

function lineClass(text) {
  if (text.startsWith('[PASS]')) return 'line pass';
  if (text.startsWith('[WARN]')) return 'line warn';
  if (text.startsWith('[FAIL]')) return 'line fail';
  if (text.startsWith('[INFO]')) return 'line info';
  if (text.startsWith('==')) return 'line section';
  if (text.startsWith('  - ')) return 'line file';
  return 'line';
}

function appendResult(result) {
  if (!result || !Array.isArray(result.lines)) throw new Error(result?.error?.message || '接口没有返回有效结果。');
  for (const line of result.lines) appendLine(line, lineClass(String(line)));
  if (result.lines.length === 0) appendLine('（无输出）', 'line muted');
}

function focusPromptIfIdle() {
  if (running || probeRunning || hasSelection()) return;
  const active = document.activeElement;
  if (active && active !== document.body && active !== input) return;
  input.focus();
}

function setRunning(value) {
  running = value;
  input.disabled = value;
  busy.hidden = !value;
  if (!value) focusPromptIfIdle();
}

function setProbeRunning(value) {
  probeRunning = value;
  for (const button of probe.buttons) button.disabled = value;
  probe.status.textContent = value ? '执行中…' : '';
}

async function runCommand(raw, { fromUser = true, echo = true } = {}) {
  const command = String(raw ?? '').trim();
  if (!command || running || probeRunning) return;
  if (fromUser) {
    history.push(command);
    historyIndex = history.length;
    draft = '';
  }
  if (command.toLowerCase() === 'clear' || command.toLowerCase() === 'cls') {
    output.replaceChildren();
    return;
  }
  if (echo) appendLine(`assosar> ${command}`, 'line command');
  setRunning(true);
  try {
    if (!window.assosarDebug) throw new Error('调试接口不可用，请重新打开应用。');
    const result = await window.assosarDebug.run(command);
    appendResult(result);
  } catch (error) {
    appendLine(`[FAIL] 调试接口错误：${error?.message || '未知错误'}`, 'line fail');
  } finally {
    setRunning(false);
  }
}

const PROBE_LABELS = {
  config: '检测人机验证',
  startAuth: '前往认证',
  session: '检查当前会话'
};

async function runProbe(action) {
  if (probeRunning) return;
  if (!window.assosarDebug?.probe) {
    appendLine('[FAIL] 登录测试接口不可用，请重新打开应用。', 'line fail');
    return;
  }
  let payload;
  if (action === 'startAuth') {
    const name = probe.account.value.trim();
    const password = probe.password.value;
    if (!name || !password) {
      appendLine('[FAIL] 请输入账号和密码。', 'line fail');
      probe.account.focus();
      return;
    }
    payload = { name, password };
  }
  setProbeRunning(true);
  appendLine(`== 登录测试：${PROBE_LABELS[action] || action} ==`, 'line section');
  try {
    const result = action === 'startAuth'
      ? await window.assosarDebug.probe.startAuth(payload)
      : await window.assosarDebug.probe[action]();
    appendResult(result);
  } catch (error) {
    appendLine(`[FAIL] 登录测试错误：${error?.message || '未知错误'}`, 'line fail');
  } finally {
    if (action === 'startAuth') probe.password.value = '';
    setProbeRunning(false);
  }
}

input.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    const command = input.value;
    if (running || probeRunning) return;
    input.value = '';
    runCommand(command);
    return;
  }
  if (event.key === 'ArrowUp') {
    if (running || probeRunning || history.length === 0) return;
    event.preventDefault();
    if (historyIndex === history.length) draft = input.value;
    if (historyIndex > 0) historyIndex -= 1;
    input.value = history[historyIndex];
    return;
  }
  if (event.key === 'ArrowDown') {
    if (running || probeRunning || history.length === 0) return;
    event.preventDefault();
    if (historyIndex < history.length) historyIndex += 1;
    input.value = historyIndex === history.length ? draft : history[historyIndex];
  }
});

for (const [id, action] of [
  ['probe-config', 'config'],
  ['probe-auth', 'startAuth'],
  ['probe-session', 'session']
]) {
  document.getElementById(id)?.addEventListener('click', () => { void runProbe(action); });
}

window.assosarDebug?.onProbeEvent?.(payload => {
  try {
    appendResult(payload);
  } catch (error) {
    appendLine(`[FAIL] 登录事件错误：${error?.message || '未知错误'}`, 'line fail');
  }
});

appendLine('Assosar 调试台已就绪。输入 help 查看命令，输入 selftest 运行自动连通性自检。', 'line info');
input.focus();
runCommand('status', { fromUser: false, echo: false }).finally(() => { void runProbe('config'); });
