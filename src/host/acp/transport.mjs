import { Readable, Writable } from 'node:stream'
import { client, methods, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import pkg from '../../../package.json' with { type: 'json' }

export class AcpHostError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

/** SDK 和子进程异常可以携带运行路径、参数或凭据。只返回 Host 自己的错误文本。 */
export function publicAcpError(error) {
  if (error instanceof AcpHostError) return error
  if (error?.code === -32000) return new AcpHostError('请先使用 Agent 的原生客户端完成登录。', 403)
  return new AcpHostError('ACP Agent 未能完成操作。')
}

/** 一种配置只启动一个连接。网页请求不参与计算启动命令、环境和工作目录。 */
export function openAcpTransport(subprocess, config, ownerSignal, update, permission) {
  ownerSignal.throwIfAborted()
  const child = subprocess.spawn({
    argv: [config.command, ...(config.args ?? [])],
    cwd: process.cwd(),
    env: config.env,
    signal: ownerSignal,
    graceMs: 1_000,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
  })
  // DSH 管理进程树和环境。SDK 只读取标准输出，诊断流中的凭据不进入网页日志。
  child.stderr?.resume()
  if (!child.stdin || !child.stdout) {
    child.terminate()
    void child.done.catch(() => {})
    throw new AcpHostError('ACP Agent 无法打开 stdio。')
  }
  const connection = client()
    .onNotification(methods.client.session.update, ({ params }) => update(params))
    .onRequest(methods.client.session.requestPermission, ({ params, signal }) => permission(params, signal))
    .connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)))
  const disconnected = new AcpHostError('ACP Agent 连接已断开。', 503)
  const stop = () => connection.close(disconnected)
  void child.done.then(stop, stop)
  ownerSignal.addEventListener('abort', stop, { once: true })
  const timeout = setTimeout(() => connection.close(new AcpHostError('等待 ACP Agent 初始化超时。', 504)), 15_000)
  timeout.unref()
  connection.signal.addEventListener('abort', () => {
    clearTimeout(timeout)
    ownerSignal.removeEventListener('abort', stop)
    child.terminate()
  }, { once: true })
  const ready = connection.agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
    clientInfo: { name: pkg.name, title: 'DSH Web', version: pkg.version },
  }).then(result => {
    if (result.protocolVersion !== PROTOCOL_VERSION) {
      throw new AcpHostError('ACP Agent 返回了不支持的协议版本。')
    }
    return result.agentCapabilities ?? {}
  }).catch(error => {
    const failure = publicAcpError(error)
    connection.close(failure)
    throw failure
  }).finally(() => clearTimeout(timeout))
  return { agent: connection.agent, signal: connection.signal, ready, close: reason => connection.close(reason) }
}
