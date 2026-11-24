import { Context } from '@deepseek-ai/cordis'

/** 从 Loader 的原生插件作用域读取控制器，并在两个服务就绪后安装对应来源。 */
export async function withNativeControllers(ctx, install) {
  const native = await globalThis.__DSH_NATIVE_CONTROLLER_SCOPES__
  if (!native?.sessions || !native.workspaces) throw new Error('无法读取 DSH 原生会话与工作区控制器。')
  const scope = ctx.isolate('sessions', native.sessions[Context.isolate].sessions)
    .isolate('workspaces', native.workspaces[Context.isolate].workspaces)
  await scope.inject(['sessions', 'workspaces'], active => install({ sessions: active.sessions, workspaces: active.workspaces }))
}
