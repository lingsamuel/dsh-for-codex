import pkg from '../../package.json' with { type: 'json' }
import { codexClientReloadEvent, conflictingClientPackages, installAggregateWorkspaceStorage, installCodexStorageScope, installCodexGraphSync,
  isolateNativeControllerEntries, nativeControllerPackages, selectCodexBoot } from '../shared/dual-web-entry.js'
import { webModeFor } from '../shared/web-mode.js'
import { createModeLoading, getModeBrandPieces, modeHandoffKey, modeHandoffStyles, showModeHandoff } from '../shared/web-mode-handoff.js'
import { webModeStatus } from './web-mode.mjs'

function scriptValue(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c')
}

/** 在本页地址固定入口，装配对应的原生与 Codex 会话来源。 */
export function installDualWebEntry(ctx, state, getAcpSources = () => ({})) {
  ctx.inject(['webServer', 'clientModules'], scope => scope.on('webserver/index-inject', (table, peer) => {
    const codexBoot = scriptValue(selectCodexBoot(scope.clientModules.graphFor(peer.principal)))
    const status = scriptValue({ ...webModeStatus(state), ...getAcpSources() })
    // 交接画面要先于 DSH 的 head 同步启动脚本，避免脚本尚未到达时露出空白页。
    table.unshift({ kind: 'style', text: `
      ${modeHandoffStyles}
      @media (prefers-reduced-motion: no-preference) {
        @view-transition { navigation: auto; }
        ::view-transition-old(root), ::view-transition-new(root) { animation-duration: 220ms; }
      }
    ` }, { kind: 'script', placement: 'head', text: `
      (() => {
        const status = ${status};
        if (status.coexist && !status.exclusive) {
          const requested = new URL(location.href).searchParams.get('mode');
          status.mode = (${webModeFor.toString()})(status, requested);
        }
        globalThis.__DSH_CODEX_WEB_MODE__ = status;
        ;(${showModeHandoff.toString()})(${scriptValue(modeHandoffKey)}, status.mode,
          ${getModeBrandPieces.toString()}, ${createModeLoading.toString()});
      })();
    ` })
    table.push({ kind: 'script', placement: 'body', text: `
      (() => {
        window.addEventListener('pageswap', event => {
          if (!document.documentElement.hasAttribute('data-codex-mode-leaving')) event.viewTransition?.skipTransition();
        });
        const status = globalThis.__DSH_CODEX_WEB_MODE__;
        const url = new URL(location.href);
        if (status.exclusive || url.searchParams.get('mode') !== status.mode) {
          url.searchParams.set('mode', status.mode);
          if (url.href !== location.href) history.replaceState(history.state, '', url);
        }
        if (status.mode === 'dsh') return;
        const aggregate = status.mode === 'aggregate';
        if (!aggregate) globalThis.__DSH_BOOT__ = ${codexBoot};
        const boot = globalThis.__DSH_BOOT__;
        const controllers = ${scriptValue(nativeControllerPackages)};
        const excluded = new Set(${scriptValue([...conflictingClientPackages])});
        ;(${installCodexGraphSync.toString()})(globalThis.__ModuleLoader__, boot, ${scriptValue(pkg.name)},
          aggregate ? graph => graph : graph => (${selectCodexBoot.toString()})(graph, excluded), () => {
            status.reloadRequired = true;
            window.dispatchEvent(new Event(${scriptValue(codexClientReloadEvent)}));
          }, aggregate ? Object.values(controllers) : [], aggregate ? entries => {
            globalThis.__DSH_NATIVE_CONTROLLER_SCOPES__ = (${isolateNativeControllerEntries.toString()})(entries, controllers);
          } : undefined);
        try {
          if (aggregate) (${installAggregateWorkspaceStorage.toString()})(window.localStorage, Storage.prototype);
          globalThis.__DSH_RESUME_TERMINAL_CLOSES__ =
            (${installCodexStorageScope.toString()})(window.localStorage, Storage.prototype, status.mode);
        } catch {}
      })();
    ` })
  }))
}

/** 极简入口沿用自身启动图和存储键，在页面启动时选择已启用的 ACP 来源。 */
export function installStandaloneAcpEntry(ctx, getAcpSources) {
  ctx.inject(['webServer'], scope => scope.on('webserver/index-inject', table => {
    const status = scriptValue({ standalone: true, ...getAcpSources() })
    table.unshift({ kind: 'script', placement: 'head', text: `
      (() => {
        const status = ${status};
        const requested = new URLSearchParams(location.search).get('mode');
        const hasSources = status.acpAgents.length || status.drainingAcpAgents?.length;
        status.mode = hasSources && requested !== 'codex' ? 'aggregate' : 'codex';
        globalThis.__DSH_CODEX_WEB_MODE__ = status;
        if (status.mode === 'aggregate') try {
          (${installAggregateWorkspaceStorage.toString()})(window.localStorage, Storage.prototype);
        } catch {}
      })();
    ` })
  }))
}
