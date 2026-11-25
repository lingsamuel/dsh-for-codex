import { FileUploadRuntime } from '@deepseek-ai/dsh-client-file-upload/src/client/runtime.ts'
import { FILE_UPLOAD_ROUTE } from '@deepseek-ai/dsh-client-file-upload/src/protocol.ts'
import { codexFileUploadRoute } from '../../shared/upload-path.js'
import { codexNativeSessionId } from './codex-session-id.js'
import { replaceMethod } from './replace-method.js'

const uploadPrefix = `${FILE_UPLOAD_ROUTE}?`

// 原生精确字节走 DSH 的会话 RPC，转换为 Blob 后可使用同一条 Codex 流式路由。
const codexUploadBody = data => data instanceof Uint8Array ? new Blob([data]) : data

function codexUploadRequest(request, aggregate = false) {
  if (!request.path.startsWith(uploadPrefix)) return request
  let search = request.path.slice(uploadPrefix.length)
  if (aggregate) {
    const query = new URLSearchParams(search)
    const sessionId = codexNativeSessionId(query.get('sessionId'))
    if (sessionId === undefined) return request
    query.set('sessionId', sessionId)
    search = query.toString()
  }
  return { ...request, path: `${codexFileUploadRoute}?${search}` }
}

/** 原生组件继续负责传输与回执解析，用独立路由把附件交给 Codex 会话。 */
export class CodexFileUploadRuntime extends FileUploadRuntime {
  upload(sessionId, data, ...options) {
    return super.upload(sessionId, codexUploadBody(data), ...options)
  }

  post(request) {
    return super.post(codexUploadRequest(request))
  }
}

/** 聚合页沿用已装配的上传服务，普通文件与图片均按发起会话转交。 */
export function installAggregateCodexFileUpload(ctx, standalone = false) {
  if (standalone) ctx.plugin(FileUploadRuntime)
  return ctx.inject(['fileUpload'], scope => scope.effect(() => {
    const runtime = scope.fileUpload
    const { upload, post } = runtime
    const restoreUpload = replaceMethod(runtime, 'upload', function (sessionId, data, ...options) {
      const body = codexNativeSessionId(sessionId) === undefined ? data : codexUploadBody(data)
      return upload.call(this, sessionId, body, ...options)
    })
    const restorePost = replaceMethod(runtime, 'post', function (request) {
      return post.call(this, codexUploadRequest(request, true))
    })
    return () => {
      restoreUpload()
      restorePost()
    }
  }))
}
