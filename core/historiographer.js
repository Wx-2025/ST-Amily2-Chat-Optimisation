import { showModelHelp } from '../ui/model-feedback.js';
import { getContext, extension_settings } from "/scripts/extensions.js";
import { characters } from "/script.js";
import { extractBlocksByTags, applyExclusionRules } from './utils/rag-tag-extractor.js';
import {
  world_names,
  createWorldInfoEntry,
} from "/scripts/world-info.js";
import {
  saveBook as loreSaveBook,
  saveBookStrictUnlocked,
  mutateBookStrict,
  withLoreLock,
  loadWorldInfo,
  loadBookFresh,
  resolveScopedWorldbookTarget,
  previewChatLedgerClear,
  clearChatLedger,
  previewChatSummaryReconciliation,
  acceptChatSummaryReconciliation,
} from "./historiography/storage.js";
import { chatLedgerTarget, chatLedgerIdentity, isChatLedgerTarget } from './historiography/chat-ledger.js';
import {
  SCOPED_WORLDBOOK_MODE, isScopedWorldbookName, isScopedWorldbookTarget,
  scopedWorldbookName,
} from './historiography/scoped-worldbook.js';
import { getChatContextEpoch, captureChatScope, chatScopesMatch } from './table-system/infra/chat-scope.js';
import { prepareChatLedgerCopy, createCardSummarySnapshot } from './historiography/chat-transfer.js';
import { hashHistoriographyText, HistoriographyLedgerError } from './historiography/segmented-ledger.js';
import { assertLegacyRecoveryScanCurrent } from './historiography/legacy-recovery.js';
import { buildRevisionHistoryCleanup } from './historiography/revision-history.js';
import { createEntryManager } from './historiography/entry-management.js';
import { createSummaryReconciler } from './historiography/reconciliation.js';
import { summaryWorldbookLinker } from './historiography/summary-worldbook-link-runtime.js';
import { extensionName, saveSettings as savePluginSettings } from "../utils/settings.js";
import { t } from '../utils/i18n/index.js';
import { pluginAuthStatus } from "../utils/auth-state.js";
import {
  getChatIdentifier,
  refreshWorldbookListOnly as refreshHostWorldbookList,
} from "./lore.js";
import {
  ingestTextToHanlinyuan,
  prepareHistoriographySegmentVectorIngestion,
} from "./rag-processor.js";
import { showSummaryModal, showHtmlModal } from "../ui/page-window.js";
import { getPresetPrompts, getMixedOrder } from '../PresetSettings/index.js';
import { generateRandomSeed } from "./api.js";
import { callNgmsAI } from "./api/Ngms_api.js";
import { captureMicroLedgerSource, attachMicroLedgerCoverage, captureMacroLedgerSource,
  attachMacroLedgerCoverage } from './progressive-memory/ledger-producer.js';
import { executeAutoHide } from "./autoHideManager.js";
import { resolveHistoriographyRuleConfig } from "../utils/config/RuleProfileManager.js";
import {
  PROGRESS_SEAL_REGEX,
  appendMicroSummaryBlock,
  buildRollingRefinementInput,
  containsReservedLedgerStructure,
  estimateHistoriographyMessagesTokens,
  estimateHistoriographyTokens,
  normalizeRefinementLimits,
  parseLedgerForRefinement,
  rollingLedgerFitsBudget,
  rollingSummaryFitsBudget,
} from "./historiography-ledger.js";
import {
  DEFAULT_SEGMENT_MAX_BLOCKS,
  HISTORIOGRAPHY_PROTOCOL_LEGACY,
  HISTORIOGRAPHY_PROTOCOL_SEGMENTED,
  LEGACY_RUNNING_LOG_COMMENT,
} from './historiography/constants.js';
import {
  assertModelSummaryBody,
  buildSegmentRefinementInput,
  diagnoseSegmentedLedger,
  estimateHistoriographyResidency,
  normalizeSegmentMaxBlocks,
  selectOldestMicroBatches,
} from './historiography/segmented-ledger.js';
import {
  buildHistoriographyProtocolDirective,
  resolveHistoriographyPromptProtocol,
  resolveHistoriographyPrompts,
} from './historiography/prompt-profiles.js';
import {
  appendSegmentedSummary,
  beginSegmentVectorIngestion,
  commitSegmentedLedgerSafeEdit,
  commitSegmentedCompaction,
  completeSegmentVectorIngestion,
  failSegmentVectorIngestion,
  inspectHistoriographyBook,
  migrateLegacyLedger,
  prepareSegmentedLedgerSafeEdit,
  previewLegacyMigration,
  repairSegmentedLedgerSafeStates,
  rollbackSegmentedLedger,
  prepareSegmentedRevisionRecovery,
  restoreSegmentedRevision,
  prepareLegacyHistoricalRecovery,
  restoreLegacyHistoricalRecovery,
} from './historiography/segmented-runtime.js';
import {
  isHistoriographyVectorJobVerified,
} from './historiography/vector-pipeline.js';
import {
  assertHistoriographyOperationLease,
  captureHistoriographyOperationLease,
} from './historiography/operation-lease.js';

let reloadEditor = () => {
    console.warn("[大史官] reloadEditor 函数不可用，可能是旧版本。已使用空函数代替。");
};
(async () => {
    try {
        const { reloadEditor: importedReloadEditor } = await import("/scripts/world-info.js");
        if (importedReloadEditor) {
            reloadEditor = name => isChatLedgerTarget(name) ? undefined : importedReloadEditor(scopedWorldbookName(name) ?? name);
            console.log("[大史官] 已成功动态导入 reloadEditor。");
        }
    } catch (error) {
        console.warn("[大史官] 动态导入 reloadEditor 失败，将使用空函数。错误信息：", error.message);
    }
})();

const refreshWorldbookListOnly = name => isChatLedgerTarget(name) ? undefined : refreshHostWorldbookList(scopedWorldbookName(name) ?? name);
function publishHistoriographyUpdate(bookName) {
    document.dispatchEvent(new CustomEvent(isChatLedgerTarget(bookName)
        ? 'amily2:historiographyLedgerCreated' : 'amily-lorebook-created', {
        detail: { bookName: scopedWorldbookName(bookName) ?? bookName, scopedSummary: isScopedWorldbookTarget(bookName) },
    }));
}

let isExpeditionRunning = false; 
let manualStopRequested = false; 

// 渐进记忆远带（真压缩·产物编排）需要定位金账条目，故导出
export const RUNNING_LOG_COMMENT = LEGACY_RUNNING_LOG_COMMENT;

function getPreferredHistoriographyProtocol() {
  return extension_settings[extensionName]?.historiographyPreferredProtocol
    === HISTORIOGRAPHY_PROTOCOL_LEGACY
    ? HISTORIOGRAPHY_PROTOCOL_LEGACY
    : HISTORIOGRAPHY_PROTOCOL_SEGMENTED;
}

function getPreferredHistoriographyPromptProtocol() {
  return resolveHistoriographyPromptProtocol(
    extension_settings[extensionName],
  );
}

function getHistoriographyResidentMaxTokens() {
  const value = Number.parseInt(
    extension_settings[extensionName]?.historiographyResidentMaxTokens,
    10,
  );
  return Number.isFinite(value)
    ? Math.max(5000, Math.min(256000, value))
    : 72000;
}

async function getHistoriographyScopeKey(targetLorebookName) {
  if (isChatLedgerTarget(targetLorebookName) || isScopedWorldbookTarget(targetLorebookName)) return targetLorebookName;
  try {
    const chatIdentifier = await getChatIdentifier();
    if (chatIdentifier) return `chat:${chatIdentifier}`;
  } catch (error) {
    console.warn('[大史官] 无法取得聊天标识，改用世界书作用域:', error);
  }
  return `worldbook:${targetLorebookName}`;
}

async function inspectTargetHistoriography(targetLorebookName = null) {
  const bookName = targetLorebookName || await getTargetLorebookName();
  if (!bookName) return null;
  return inspectHistoriographyBook(
    bookName,
    getPreferredHistoriographyProtocol(),
  );
}

async function readHistoriographyContextKey() {
  const identity = chatLedgerIdentity(getContext());
  return identity ? `${identity}:${getChatContextEpoch()}` : null;
}

const recoveryEpochs = new Map();
const leaseRecoveryEpochs = new WeakMap();
const revisionRecoveryLeases = new WeakMap();
const legacyRecoveryLeases = new WeakMap();

export function pauseForLedgerEntryRemoval(bookName) {
  recoveryEpochs.set(bookName, (recoveryEpochs.get(bookName) || 0) + 1);
  if (isExpeditionRunning) stopExpedition();
  const settings = extension_settings[extensionName];
  if (settings) {
    settings.historiographySmallAutoEnable = false;
    savePluginSettings();
  }
}

function invalidateReboundChatSummary(event) {
  const target = event.detail?.target;
  if (!isChatLedgerTarget(target)) return;
  recoveryEpochs.set(target, (recoveryEpochs.get(target) || 0) + 1);
}

export function createChatSummaryClearActions({ getContext, getSettings, getAuthState,
  previewClear, clear, getEpoch, pause }) {
  const previews = new WeakMap();
  const stale = () => {
    throw Object.assign(new Error('Chat summary clear preview is no longer current.'), { code: 'HISTORIOGRAPHY_STALE_LEDGER' });
  };
  return {
    async preview() {
      const context = getContext();
      const scope = captureChatScope(context);
      const identity = chatLedgerIdentity(context);
      if (!identity || getSettings()?.historiographyStorageMode !== 'chat') stale();
      const lease = captureHistoriographyOperationLease({ authState: getAuthState(), targetKey: identity });
      const target = await chatLedgerTarget(context);
      let epoch = getEpoch(target);
      // Store guards are synchronous: never pass the async execution-lease checker here.
      const guard = () => {
        if (getSettings()?.historiographyStorageMode !== 'chat'
          || !chatScopesMatch(scope, captureChatScope(getContext()))
          || chatLedgerIdentity(getContext()) !== identity || getEpoch(target) !== epoch) stale();
        assertHistoriographyOperationLease(lease, { authState: getAuthState(), targetKey: identity });
      };
      guard();
      const token = await previewClear(target);
      guard();
      const raw = token.backup;
      const populated = value => value != null && !['', '[]', '{}'].includes(
        typeof value === 'string' ? value : JSON.stringify(value));
      const hasData = raw != null && (Object.keys(raw.book.entries).length > 0
        || Object.entries(raw.book).some(([key, value]) => key !== 'entries' && populated(value))
        || Object.entries(raw).some(([key, value]) => !['version', 'identity', 'revision', 'book'].includes(key) && populated(value)));
      const preview = Object.freeze({ target, identity, revision: token.revision, hasData,
        get backup() { return token.backup; },
      });
      previews.set(preview, { token, guard, beforeWrite: () => {
        guard();
        pause(target);
        // Accept only our own single invalidation, never swallow a concurrent epoch change.
        epoch += 1;
        guard();
      } });
      return preview;
    },
    async clear(preview, { confirmed, backupConfirmed } = {}) {
      const pending = previews.get(preview);
      if (!pending) stale();
      if (confirmed !== true) return { ok: true, committed: false, changed: false };
      pending.guard();
      if (!preview.hasData) return { ok: true, committed: false, changed: false };
      if (backupConfirmed !== true) throw Object.assign(new Error('Backup confirmation required.'), {
        code: 'HISTORIOGRAPHY_CLEAR_BACKUP_REQUIRED',
      });
      previews.delete(preview);
      return clear(pending.token, { confirmed: true, backupConfirmed: true,
        assertCurrent: pending.guard, beforeWrite: pending.beforeWrite });
    },
  };
}

const chatSummaryClearActions = createChatSummaryClearActions({
  getContext, getSettings: () => extension_settings[extensionName], getAuthState: () => pluginAuthStatus,
  previewClear: previewChatLedgerClear, clear: clearChatLedger,
  getEpoch: target => recoveryEpochs.get(target) || 0, pause: pauseForLedgerEntryRemoval,
});
export const previewActiveChatSummaryClear = () => chatSummaryClearActions.preview();
export const clearActiveChatSummary = (preview, options) => chatSummaryClearActions.clear(preview, options);

document.addEventListener('amily2:historiographyChatRebound', invalidateReboundChatSummary);

async function captureHistoriographyExecutionLease({
  targetLorebookName = null,
  requireCurrentTarget = true,
} = {}) {
  const targetKey = requireCurrentTarget
    ? (targetLorebookName || await getTargetLorebookName())
    : targetLorebookName;
  const lease = captureHistoriographyOperationLease({
    authState: pluginAuthStatus,
    targetKey,
    contextKey: requireCurrentTarget
      ? await readHistoriographyContextKey()
      : null,
  });
  leaseRecoveryEpochs.set(lease, recoveryEpochs.get(targetKey) || 0);
  return lease;
}

async function assertHistoriographyExecutionLease(
  lease,
  { targetLorebookName = null, requireCurrentTarget = true } = {},
) {
  const targetKey = requireCurrentTarget
    ? await getTargetLorebookName()
    : (targetLorebookName || lease?.targetKey || null);
  if (leaseRecoveryEpochs.has(lease)
    && leaseRecoveryEpochs.get(lease) !== (recoveryEpochs.get(targetKey) || 0)) {
    const error = new Error('史册已回滚，此前生成的总结／向量任务已经失效。');
    error.code = 'HISTORIOGRAPHY_STALE_LEDGER';
    throw error;
  }
  return assertHistoriographyOperationLease(lease, {
    authState: pluginAuthStatus,
    targetKey,
    contextKey: requireCurrentTarget
      ? await readHistoriographyContextKey()
      : null,
  });
}

async function assertHistoriographyTargetLease(
  targetLorebookName,
  operationLease = null,
) {
  if (operationLease) {
    return assertHistoriographyExecutionLease(operationLease, {
      targetLorebookName,
      requireCurrentTarget: true,
    });
  }
  if (await getTargetLorebookName() !== targetLorebookName) {
    const error = new Error('向量任务执行期间当前聊天的目标世界书已经变化。');
    error.code = 'HISTORIOGRAPHY_STALE_LEDGER';
    throw error;
  }
}

function isHistoriographyOperationInvalidation(error) {
  return error?.code === 'HISTORIOGRAPHY_STALE_LEDGER'
    || error?.code === 'HISTORIOGRAPHY_AUTHORIZATION_CHANGED'
    || error?.code === 'HISTORIOGRAPHY_AUTHORIZATION_REQUIRED';
}

export async function readGoldenLedgerProgress(targetLorebookName) {
  if (!targetLorebookName) return 0;
  try {
    const inspected = await inspectTargetHistoriography(targetLorebookName);
    if (!inspected?.exists) return 0;
    if (inspected.protocol === HISTORIOGRAPHY_PROTOCOL_SEGMENTED) {
      return inspected.validated?.manifest?.lastSummarizedFloor || 0;
    }
    const match = inspected.legacyRecord?.entry?.content?.match(
      PROGRESS_SEAL_REGEX,
    );
    return match ? parseInt(match[1], 10) : 0;
  } catch (error) {
    console.error(`[大史官] 阅览《${targetLorebookName}》天机时出错:`, error);
    return 0;
  }
}

const refinementReminderKeys = new Set();
const vectorizedRollingContentFingerprints = new Set();

async function runHistoriographyPostCommitEffect(label, effect) {
  try {
    await effect();
  } catch (error) {
    // The ledger is already durable. A UI/cache-adjacent effect must never
    // turn that commit into a reported failure that the user could retry.
    console.warn(`[大史官] 史册已提交，但后续动作“${label}”失败:`, error);
  }
}

function captureSummaryWorldbookLinkReceipt() {
  const settings = extension_settings[extensionName];
  if (settings?.historiographyStorageMode !== SCOPED_WORLDBOOK_MODE
    || settings.plotOpt_autoLinkSummaryWorldbook !== true) return null;
  const context = getContext();
  const avatar = context?.characters?.[context.characterId]?.avatar;
  if (context?.groupId != null || !avatar) return null;
  return { scope: captureChatScope(context), avatar };
}

function linkCommittedSummaryWorldbook(target, receipt, { notifyOnLink = false } = {}) {
  if (!receipt || !isScopedWorldbookTarget(target)) return;
  return runHistoriographyPostCommitEffect('关联总结世界书', async () => {
    const status = await summaryWorldbookLinker.linkAfterSummary({ ...receipt, target });
    if (notifyOnLink && status === 'linked') publishHistoriographyUpdate(target);
  });
}

async function fingerprintText(text) {
  const value = String(text ?? "");
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof TextEncoder === "function") {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(value));
    return `sha256:${Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, "0")).join("")}`;
  }
  // Non-cryptographic fallback is only an idempotency hint for old hosts.
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export async function getActiveLedgerRefinementStatus() {
  const targetLorebookName = await getTargetLorebookName();
  if (!targetLorebookName) {
    return {
      available: false,
      targetLorebookName: null,
      loreKey: null,
      parsed: null,
    };
  }

  const inspected = await inspectTargetHistoriography(targetLorebookName);
  if (!inspected?.exists) {
    return {
      available: false,
      targetLorebookName,
      loreKey: null,
      protocol: inspected?.protocol || getPreferredHistoriographyProtocol(),
      parsed: null,
    };
  }
  if (inspected.protocol === HISTORIOGRAPHY_PROTOCOL_SEGMENTED) {
    const validated = inspected.validated;
    return {
      available: true,
      targetLorebookName,
      loreKey: inspected.manifestRecord.key,
      protocol: HISTORIOGRAPHY_PROTOCOL_SEGMENTED,
      parsed: {
        valid: true,
        totalFloors: validated.manifest.lastSummarizedFloor,
        compiledFloor: validated.segments.at(-1)?.endFloor || 0,
        pendingBlockCount: validated.batches.length,
        pendingMicroContent: validated.batches
          .map(batch => batch.text)
          .join('\n\n---\n\n'),
      },
      segmented: validated,
    };
  }
  const { key: loreKey, entry } = inspected.legacyRecord;
  return {
    available: true,
    targetLorebookName,
    loreKey,
    protocol: HISTORIOGRAPHY_PROTOCOL_LEGACY,
    parsed: parseLedgerForRefinement(entry.content),
  };
}

export async function getHistoriographyLedgerStatus() {
  const storageMode = extension_settings[extensionName]?.historiographyStorageMode;
  const targetLorebookName = await getTargetLorebookName();
  const target = { targetLorebookName, storageMode, bookDisplayName: scopedWorldbookName(targetLorebookName) };
  if (!targetLorebookName) {
    return {
      available: false,
      ...target,
      protocol: getPreferredHistoriographyProtocol(),
      reason: 'no-target',
    };
  }
  let inspected;
  try {
    inspected = await inspectTargetHistoriography(targetLorebookName);
  } catch (error) {
    if (storageMode === SCOPED_WORLDBOOK_MODE && target.bookDisplayName && error instanceof HistoriographyLedgerError) {
      error.scopedWorldbookStatus = { ...target, errorCode: error.code };
    }
    throw error;
  }
  if (target.bookDisplayName) {
    target.hasBackground = Boolean(Object.keys(inspected?.bookData?.background?.entries || {}).length);
  }
  if (!inspected?.exists) {
    return {
      available: false,
      ...target,
      protocol: inspected?.protocol || getPreferredHistoriographyProtocol(),
      reason: 'no-ledger',
    };
  }
  if (inspected.protocol === HISTORIOGRAPHY_PROTOCOL_SEGMENTED) {
    const { manifest, batches, segments } = inspected.validated;
    const vectorStates = segments.reduce((counts, segment) => {
      const state = String(segment.vector?.state || 'not-requested');
      counts[state] = (counts[state] || 0) + 1;
      return counts;
    }, {});
    const residency = estimateHistoriographyResidency({
      segments,
      tailContent: inspected.validated.tailRecord.entry.content,
      maxTokens: getHistoriographyResidentMaxTokens(),
    });
    return {
      available: true,
      ...target,
      protocol: HISTORIOGRAPHY_PROTOCOL_SEGMENTED,
      manifestKey: inspected.manifestRecord.key,
      revision: manifest.revision,
      lastSummarizedFloor: manifest.lastSummarizedFloor,
      segmentCount: segments.length,
      pendingBlockCount: batches.length,
      tailStartFloor: manifest.tail.startFloor,
      tailEndFloor: manifest.tail.endFloor,
      migrated: Boolean(manifest.migration),
      canRollback: true,
      vectorStates,
      vectorLoadedCount: segments.filter(segment => segment.loaded).length,
      vectorUnloadedCount: segments.filter(segment => !segment.loaded).length,
      canRetryVectors: segments.length > 0,
      residency,
    };
  }
  const parsed = parseLedgerForRefinement(
    inspected.legacyRecord.entry.content,
  );
  return {
    available: true,
    ...target,
    protocol: HISTORIOGRAPHY_PROTOCOL_LEGACY,
    legacyKey: inspected.legacyRecord.key,
    lastSummarizedFloor: parsed.totalFloors,
    compiledFloor: parsed.compiledFloor,
    pendingBlockCount: parsed.pendingBlockCount,
    migrationAvailable: true,
    migrationBlockedReason: parsed.reason || '',
  };
}

export async function getActiveLegacyRecoverySnapshot({ signal, assertCurrent } = {}) {
  const scope = captureChatScope(getContext());
  const identity = chatLedgerIdentity(getContext());
  const targetImage = () => JSON.stringify([
    extension_settings[extensionName]?.historiographyStorageMode,
    extension_settings[extensionName]?.lorebookTarget,
    characters[getContext().characterId]?.data?.extensions?.world,
  ]);
  const expectedTarget = targetImage();
  const checkpoint = () => {
    assertLegacyRecoveryScanCurrent({ signal, assertCurrent });
    if (!chatScopesMatch(scope, captureChatScope(getContext()))
        || identity !== chatLedgerIdentity(getContext())) throw Object.assign(new Error('HISTORIOGRAPHY_STALE_LEDGER'), {
      code: 'HISTORIOGRAPHY_STALE_LEDGER',
    });
    if (targetImage() !== expectedTarget) throw Object.assign(new Error('HISTORIOGRAPHY_STALE_LEDGER'), {
      code: 'HISTORIOGRAPHY_STALE_LEDGER',
    });
  };
  checkpoint();
  const bookName = await getTargetLorebookName();
  checkpoint();
  if (!bookName) throw new Error(t('summaryWorkflow.restoreNoTarget'));
  const lease = await captureHistoriographyExecutionLease({ targetLorebookName: bookName });
  checkpoint();
  const snapshot = await prepareLegacyHistoricalRecovery({ bookName, signal, assertCurrent: checkpoint });
  checkpoint();
  await assertHistoriographyTargetLease(bookName, lease);
  checkpoint();
  legacyRecoveryLeases.set(snapshot, lease);
  return snapshot;
}

export async function applyActiveLegacyRecovery(snapshot) {
  const lease = legacyRecoveryLeases.get(snapshot);
  if (!lease) throw new Error(t('summaryWorkflow.previewTargetChanged'));
  const persistence = await restoreLegacyHistoricalRecovery({
    bookName: lease.targetKey,
    request: snapshot,
    assertTarget: () => assertHistoriographyTargetLease(lease.targetKey, lease),
  });
  if (!persistence.committed) throw new Error(t('summaryWorkflow.historyRecoveryNotSaved'));
  legacyRecoveryLeases.delete(snapshot);
  recoveryEpochs.set(lease.targetKey, (recoveryEpochs.get(lease.targetKey) || 0) + 1);
  if (isExpeditionRunning) stopExpedition();
  await runHistoriographyPostCommitEffect('刷新历史正文还原后的世界书', () => reloadEditor(lease.targetKey));
  return persistence.mutation;
}

export async function getActiveLedgerRevisionSnapshot() {
  const bookName = await getTargetLorebookName();
  if (!bookName) throw new Error('当前聊天没有目标世界书。');
  const lease = await captureHistoriographyExecutionLease({ targetLorebookName: bookName });
  // Recovery must remain available even when the normal status validator fails.
  const snapshot = await prepareSegmentedRevisionRecovery({ bookName });
  await assertHistoriographyTargetLease(bookName, lease);
  revisionRecoveryLeases.set(snapshot, lease);
  return snapshot;
}

const historyCleanupLeases = new WeakMap();
const summaryComparisonLeases = new WeakMap();
const createComparisonEntry = (name, draft) => {
  const entry = createWorldInfoEntry(name, draft);
  const key = Object.keys(draft.entries).find(id => draft.entries[id] === entry);
  if (!entry || key === undefined) throw new Error('Summary entry creation failed.');
  return { key, uid: String(entry.uid ?? key), entry };
};
const summaryReconciler = createSummaryReconciler({ load: loadBookFresh, mutate: mutateBookStrict,
  createEntry: createComparisonEntry });

export async function previewActiveSummaryReconciliation() {
  const bookName = await getTargetLorebookName();
  if (!bookName) throw new Error('No summary target.');
  const lease = await captureHistoriographyExecutionLease({ targetLorebookName: bookName });
  const guard = () => assertHistoriographyTargetLease(bookName, lease);
  const preview = isChatLedgerTarget(bookName)
    ? await previewChatSummaryReconciliation(bookName) : await summaryReconciler.preview(bookName, guard);
  await guard();
  summaryComparisonLeases.set(preview, { lease, guard });
  return preview;
}

export async function acceptActiveSummaryReconciliation(preview, options) {
  const pending = summaryComparisonLeases.get(preview);
  if (!pending || options?.confirmed !== true || options?.backupConfirmed !== true) throw new Error('Comparison confirmation required.');
  await pending.guard();
  summaryComparisonLeases.delete(preview);
  const result = isChatLedgerTarget(preview.bookName)
    ? await acceptChatSummaryReconciliation(preview, { ...options, assertCurrent: pending.guard,
      createEntry: draft => createComparisonEntry(preview.bookName, draft) })
    : await summaryReconciler.accept(preview, options);
  if (!result.verified) throw new Error('Summary acceptance save is unconfirmed.');
  recoveryEpochs.set(preview.bookName, (recoveryEpochs.get(preview.bookName) || 0) + 1);
  if (isExpeditionRunning) stopExpedition();
  await runHistoriographyPostCommitEffect('确认当前总结后暂停自动总结', () => {
    extension_settings[extensionName].historiographySmallAutoEnable = false;
    const toggle = document.getElementById('amily2_mhb_small_auto_enabled');
    if (toggle) toggle.checked = false;
    savePluginSettings();
  });
  await runHistoriographyPostCommitEffect('刷新已确认的总结', () => reloadEditor(preview.bookName));
  return result;
}
const historyCleanupManager = createEntryManager({ load: loadBookFresh,
  mutate: (name, fn) => mutateBookStrict(name, fn, { verifyAfterSave: true }),
  // The summary dialog requires an exported backup acknowledgement before apply.
  backup: async () => true });

export async function previewActiveSummaryHistoryCleanup() {
  const bookName = await getTargetLorebookName();
  if (!bookName) throw new Error('No summary target.');
  const lease = await captureHistoriographyExecutionLease({ targetLorebookName: bookName });
  if (await historyCleanupManager.reconcile(bookName) === 'conflict') {
    throw Object.assign(new Error('Cleanup save is uncertain.'), { code: 'ENTRY_SAVE_UNCERTAIN' });
  }
  const source = await loadBookFresh(bookName);
  const plan = await buildRevisionHistoryCleanup(source, bookName);
  await assertHistoriographyTargetLease(bookName, lease);
  const preview = Object.freeze({ bookName, removedCount: plan.removedCount, removedBytes: plan.removedBytes,
    revision: plan.revision, floor: plan.floor, get backup() { return structuredClone(source); } });
  historyCleanupLeases.set(preview, { lease, source });
  return preview;
}

export async function clearActiveSummaryHistory(preview, { confirmed, backupConfirmed } = {}) {
  const pending = historyCleanupLeases.get(preview);
  if (!pending || confirmed !== true || backupConfirmed !== true) throw new Error('Cleanup confirmation required.');
  historyCleanupLeases.delete(preview);
  const guard = () => assertHistoriographyTargetLease(preview.bookName, pending.lease);
  await guard();
  const result = await historyCleanupManager.apply(preview.bookName, pending.source,
    { type: 'cleanup-summary-history' }, guard);
  if (result.changed && result.verified) {
    await runHistoriographyPostCommitEffect('刷新总结历史清理结果', () => reloadEditor(preview.bookName));
  }
  return result;
}

export async function applyActiveLedgerRevisionRecovery(snapshot, checkpointId, keepThroughFloor) {
  const lease = revisionRecoveryLeases.get(snapshot);
  if (!lease || snapshot.bookName !== await getTargetLorebookName()) {
    throw new Error('回滚窗口已失效或聊天已切换，请重新打开。');
  }
  const persistence = await restoreSegmentedRevision({
    bookName: snapshot.bookName,
    request: { ...snapshot, checkpointId, keepThroughFloor },
    assertTarget: () => assertHistoriographyTargetLease(snapshot.bookName, lease),
  });
  if (!persistence.committed) throw new Error('回滚尚未确认保存。');
  revisionRecoveryLeases.delete(snapshot);
  recoveryEpochs.set(snapshot.bookName, (recoveryEpochs.get(snapshot.bookName) || 0) + 1);
  if (isExpeditionRunning) stopExpedition();
  await runHistoriographyPostCommitEffect('回滚后暂停自动总结', () => {
    extension_settings[extensionName].historiographySmallAutoEnable = false;
    const toggle = document.getElementById('amily2_mhb_small_auto_enabled');
    if (toggle) toggle.checked = false;
    savePluginSettings();
  });
  await runHistoriographyPostCommitEffect('刷新回滚后的世界书', () => reloadEditor(snapshot.bookName));
  return persistence.mutation;
}

export async function getActiveLedgerSafeEditSnapshot() {
  const targetLorebookName = await getTargetLorebookName();
  if (!targetLorebookName) {
    throw new Error('当前聊天没有可用的目标世界书。');
  }
  const operationLease = await captureHistoriographyExecutionLease({
    targetLorebookName,
    requireCurrentTarget: true,
  });
  const snapshot = await prepareSegmentedLedgerSafeEdit({
    bookName: targetLorebookName,
  });
  await assertHistoriographyTargetLease(
    targetLorebookName,
    operationLease,
  );
  return {
    ...snapshot,
    targetLorebookName,
  };
}

export async function applyActiveLedgerSafeEdit(
  snapshot,
  editId,
  replacementText,
) {
  const targetLorebookName = await getTargetLorebookName();
  if (!targetLorebookName
    || targetLorebookName !== snapshot?.targetLorebookName
    || targetLorebookName !== snapshot?.bookName) {
    const error = new Error('保存前当前聊天的目标世界书已经变化。');
    error.code = 'HISTORIOGRAPHY_STALE_LEDGER';
    throw error;
  }
  const document = snapshot.documents?.find(candidate =>
    candidate.editId === String(editId ?? ''));
  if (!document) {
    const error = new Error('安全修改窗口中的目标已经失效。');
    error.code = 'HISTORIOGRAPHY_SAFE_EDIT_TARGET_INVALID';
    throw error;
  }
  const operationLease = await captureHistoriographyExecutionLease({
    targetLorebookName,
    requireCurrentTarget: true,
  });
  await assertHistoriographyTargetLease(
    targetLorebookName,
    operationLease,
  );
  const settings = extension_settings[extensionName] || {};
  const limits = normalizeRefinementLimits(settings);
  const persistence = await commitSegmentedLedgerSafeEdit({
    bookName: targetLorebookName,
    manifestKey: snapshot.manifestKey,
    expectedRevision: snapshot.revision,
    targetKind: document.kind,
    targetId: document.targetId,
    expectedContentHash: document.expectedContentHash,
    replacementText,
    maxTailTokens: limits.inputMaxTokens,
    maxResidentTokens: getHistoriographyResidentMaxTokens(),
  });
  if (!persistence.committed && !persistence.mutation?.idempotent) {
    const reason = persistence.mutation?.reason;
    const error = new Error(
      reason === 'tail-budget'
        ? `修改后的活动微言录约 ${persistence.mutation.estimatedTokens} Token，超过 ${persistence.mutation.maxTokens} Token 上限。`
        : reason === 'resident-budget'
          ? `修改后的常驻史册约 ${persistence.mutation.estimatedTokens} Token，超过 ${persistence.mutation.maxTokens} Token 上限。`
          : '安全修订事务未确认持久化。',
    );
    error.code = reason === 'tail-budget'
      ? 'HISTORIOGRAPHY_TAIL_BUDGET_EXCEEDED'
      : reason === 'resident-budget'
        ? 'HISTORIOGRAPHY_RESIDENT_BUDGET_EXCEEDED'
        : 'HISTORIOGRAPHY_SAFE_EDIT_NOT_COMMITTED';
    throw error;
  }
  if (persistence.committed) {
    await runHistoriographyPostCommitEffect(
      '刷新安全修订后的世界书编辑器',
      () => reloadEditor(targetLorebookName),
    );
  }
  return persistence.mutation;
}

/**
 * Check every immutable macro segment against the currently configured
 * embedding space. An exact verified job is skipped. Retryable jobs and jobs
 * whose model or dimensions now produce a different fingerprint are delivered
 * idempotently and must pass read-back before any segment unloads.
 */
export async function retryActiveSegmentVectors({
  onProgress = null,
} = {}) {
  const targetLorebookName = await getTargetLorebookName();
  if (!targetLorebookName) {
    throw new Error('当前聊天没有可用的目标世界书。');
  }
  const operationLease = await captureHistoriographyExecutionLease({
    targetLorebookName,
    requireCurrentTarget: true,
  });
  const inspected = await inspectTargetHistoriography(targetLorebookName);
  await assertHistoriographyTargetLease(
    targetLorebookName,
    operationLease,
  );
  if (!inspected?.exists
    || inspected.protocol !== HISTORIOGRAPHY_PROTOCOL_SEGMENTED) {
    throw new Error('当前没有可检查的分段史册。');
  }
  const manifestKey = inspected.manifestRecord.key;
  const { ledgerId, scopeKey } = inspected.validated.manifest;
  const segments = [...inspected.validated.segments]
    .sort((left, right) => left.startFloor - right.startFloor);
  const retainRecent = extension_settings[extensionName]
    ?.historiographyVectorRetainRecent ?? 2;
  const residentMaxTokens = getHistoriographyResidentMaxTokens();
  const summary = {
    targetLorebookName,
    total: segments.length,
    verified: 0,
    skipped: 0,
    failed: 0,
    failures: [],
  };
  const report = detail => {
    if (typeof onProgress === 'function') {
      onProgress({ ...summary, ...detail });
    }
  };

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    let persistedJob = null;
    report({
      phase: 'preparing',
      index: index + 1,
      segmentId: segment.segmentId,
    });
    try {
      await assertHistoriographyTargetLease(
        targetLorebookName,
        operationLease,
      );
      const prepared = await prepareHistoriographySegmentVectorIngestion({
        ledgerId,
        scopeKey,
        segmentId: segment.segmentId,
        contentHash: segment.contentHash,
        text: segment.entry.content,
        bookName: targetLorebookName,
        startFloor: segment.startFloor,
        endFloor: segment.endFloor,
      });
      await assertHistoriographyTargetLease(
        targetLorebookName,
        operationLease,
      );
      if (isHistoriographyVectorJobVerified(segment, prepared.job)) {
        summary.skipped += 1;
        report({
          phase: 'skipped',
          index: index + 1,
          segmentId: segment.segmentId,
        });
        continue;
      }
      const pending = await beginSegmentVectorIngestion({
        bookName: targetLorebookName,
        manifestKey,
        segmentId: segment.segmentId,
        contentHash: segment.contentHash,
        job: prepared.job,
        retainRecent,
        residentMaxTokens,
      });
      persistedJob = pending.mutation?.job || prepared.job;
      await assertHistoriographyTargetLease(
        targetLorebookName,
        operationLease,
      );
      report({
        phase: 'delivering',
        index: index + 1,
        segmentId: segment.segmentId,
      });
      const receipt = await prepared.deliver(persistedJob);
      await assertHistoriographyTargetLease(
        targetLorebookName,
        operationLease,
      );
      await completeSegmentVectorIngestion({
        bookName: targetLorebookName,
        manifestKey,
        segmentId: segment.segmentId,
        contentHash: segment.contentHash,
        jobId: persistedJob.jobId,
        receipt,
        retainRecent,
        residentMaxTokens,
      });
      summary.verified += 1;
      report({
        phase: 'verified',
        index: index + 1,
        segmentId: segment.segmentId,
      });
    } catch (error) {
      summary.failed += 1;
      summary.failures.push({
        segmentId: segment.segmentId,
        code: String(error?.code || 'HISTORIOGRAPHY_VECTOR_FAILED'),
      });
      try {
        await assertHistoriographyTargetLease(
          targetLorebookName,
          operationLease,
        );
        await failSegmentVectorIngestion({
          bookName: targetLorebookName,
          manifestKey,
          segmentId: segment.segmentId,
          contentHash: segment.contentHash,
          jobId: persistedJob?.jobId || null,
          errorCode: error?.code,
          retainRecent,
          residentMaxTokens,
        });
      } catch (stateError) {
        if (isHistoriographyOperationInvalidation(stateError)) {
          throw stateError;
        }
        console.warn('[大史官] 记录分段向量重试状态失败:', stateError);
      }
      report({
        phase: 'failed',
        index: index + 1,
        segmentId: segment.segmentId,
      });
      if (isHistoriographyOperationInvalidation(error)) throw error;
    }
  }
  await assertHistoriographyTargetLease(
    targetLorebookName,
    operationLease,
  );
  await runHistoriographyPostCommitEffect(
    '刷新向量重建后的世界书编辑器',
    () => reloadEditor(targetLorebookName),
  );
  report({ phase: 'completed', index: segments.length });
  return summary;
}

export async function diagnoseActiveHistoriographyLedger() {
  const targetLorebookName = await getTargetLorebookName();
  if (!targetLorebookName) {
    throw new Error('当前聊天没有可用的目标世界书。');
  }
  const operationLease = await captureHistoriographyExecutionLease({
    targetLorebookName,
    requireCurrentTarget: true,
  });
  const bookData = await loadWorldInfo(targetLorebookName);
  await assertHistoriographyTargetLease(
    targetLorebookName,
    operationLease,
  );
  const report = await diagnoseSegmentedLedger(bookData || { entries: {} });
  return {
    ...report,
    targetLorebookName,
    generatedAt: new Date().toISOString(),
  };
}

export async function repairActiveHistoriographyLedger(reportSnapshot) {
  const targetLorebookName = await getTargetLorebookName();
  if (!targetLorebookName
    || targetLorebookName !== reportSnapshot?.targetLorebookName) {
    const error = new Error('修复确认前当前聊天的目标世界书已经变化。');
    error.code = 'HISTORIOGRAPHY_STALE_LEDGER';
    throw error;
  }
  const operationLease = await captureHistoriographyExecutionLease({
    targetLorebookName,
    requireCurrentTarget: true,
  });
  await assertHistoriographyTargetLease(
    targetLorebookName,
    operationLease,
  );
  const result = await repairSegmentedLedgerSafeStates({
    bookName: targetLorebookName,
    expectedInspectionId: reportSnapshot.inspectionId,
  });
  await runHistoriographyPostCommitEffect(
    '刷新安全加载修复后的世界书编辑器',
    () => reloadEditor(targetLorebookName),
  );
  return result.mutation;
}

export async function previewActiveLedgerMigration() {
  const targetLorebookName = await getTargetLorebookName();
  if (!targetLorebookName) {
    throw new Error('当前聊天没有可用的目标世界书。');
  }
  const operationLease = await captureHistoriographyExecutionLease({
    targetLorebookName,
    requireCurrentTarget: true,
  });
  const preview = await previewLegacyMigration({
    bookName: targetLorebookName,
    scopeKey: await getHistoriographyScopeKey(targetLorebookName),
  });
  await assertHistoriographyTargetLease(
    targetLorebookName,
    operationLease,
  );
  const { blueprint } = preview;
  return {
    targetLorebookName,
    legacyKey: preview.legacyKey,
    migratable: blueprint.migratable,
    expectedSourceHash: blueprint.sourceContentHash,
    totalFloors: blueprint.parsed.totalFloors,
    compiledFloor: blueprint.parsed.compiledFloor,
    pendingBlockCount: blueprint.parsed.batches.length,
    diagnostics: blueprint.parsed.diagnostics,
    macroPreview: blueprint.parsed.macroBody.slice(0, 1200),
  };
}

export async function executeActiveLedgerMigration(previewSnapshot) {
  const targetLorebookName = await getTargetLorebookName();
  if (!targetLorebookName
    || targetLorebookName !== previewSnapshot?.targetLorebookName) {
    throw new Error('迁移确认前当前聊天的目标世界书已经变化。');
  }
  const operationLease = await captureHistoriographyExecutionLease({
    targetLorebookName,
    requireCurrentTarget: true,
  });
  const scopeKey = await getHistoriographyScopeKey(targetLorebookName);
  await assertHistoriographyTargetLease(
    targetLorebookName,
    operationLease,
  );
  const persistence = await migrateLegacyLedger({
    bookName: targetLorebookName,
    scopeKey,
    legacyKey: previewSnapshot.legacyKey,
    expectedSourceHash: previewSnapshot.expectedSourceHash,
  });
  if (!persistence.committed) {
    throw new Error('迁移事务未确认持久化。');
  }
  await runHistoriographyPostCommitEffect(
    '刷新世界书编辑器',
    () => reloadEditor(targetLorebookName),
  );
  return persistence.mutation;
}

export async function rollbackActiveSegmentedLedger(statusSnapshot) {
  const targetLorebookName = await getTargetLorebookName();
  if (!targetLorebookName
    || targetLorebookName !== statusSnapshot?.targetLorebookName) {
    throw new Error('回滚确认前当前聊天的目标世界书已经变化。');
  }
  const operationLease = await captureHistoriographyExecutionLease({
    targetLorebookName,
    requireCurrentTarget: true,
  });
  await assertHistoriographyTargetLease(
    targetLorebookName,
    operationLease,
  );
  const persistence = await rollbackSegmentedLedger({
    bookName: targetLorebookName,
    manifestKey: statusSnapshot.manifestKey,
    expectedRevision: statusSnapshot.revision,
  });
  if (!persistence.committed) {
    throw new Error('回滚事务未确认持久化。');
  }
  await runHistoriographyPostCommitEffect(
    '刷新世界书编辑器',
    () => reloadEditor(targetLorebookName),
  );
  return persistence.mutation;
}

async function maybeNotifyRefinementThreshold() {
  try {
    const settings = extension_settings[extensionName] || {};
    const limits = normalizeRefinementLimits(settings);
    const status = await getActiveLedgerRefinementStatus();
    const pendingBlocks = status.parsed?.pendingBlockCount || 0;
    if (!status.available || pendingBlocks < limits.reminderBlocks) return;

    const reminderBand = Math.floor(pendingBlocks / limits.reminderBlocks);
    const reminderKey =
      `${status.targetLorebookName}:${status.loreKey}:`
      + `${status.parsed?.compiledFloor || 0}:${reminderBand}`;
    if (refinementReminderKeys.has(reminderKey)) return;
    refinementReminderKeys.add(reminderKey);

    toastr.warning(
      t('summaryWorkflow.mergeReminder', { count: pendingBlocks }),
      t('summaryWorkflow.mergePending'),
      { timeOut: 10000 },
    );
  } catch (error) {
    console.warn("[大史官] 检查宏史卷重铸阈值失败，已跳过提醒:", error);
  }
}

export async function checkAndTriggerAutoSummary() {
  if (isExpeditionRunning) {
    return;
  }

  const settings = extension_settings[extensionName];
  if (!settings.historiographySmallAutoEnable) return;

  const storageMode = settings.historiographyStorageMode;
  const lorebookTarget = settings.lorebookTarget;
  const context = getContext();
  const scope = captureChatScope(context);
  const targetLorebookName = await getTargetLorebookName();

  if (!targetLorebookName) return;

  const characterCount = await readGoldenLedgerProgress(targetLorebookName);
  if (!chatScopesMatch(scope, captureChatScope(getContext()))
    || storageMode !== settings.historiographyStorageMode
    || lorebookTarget !== settings.lorebookTarget) return;
  const currentChatLength = context.chat.length;
  const retentionCount = settings.historiographyRetentionCount ?? 5;
  const summarizableLength = currentChatLength - retentionCount;
  const unsummarizedCount = summarizableLength - characterCount;

  if (unsummarizedCount >= settings.historiographySmallTriggerThreshold) {
    const batchSize = settings.historiographySmallTriggerThreshold;
    const startFloor = characterCount + 1;
    const endFloor = Math.min(characterCount + batchSize, summarizableLength);
    
    console.log(`[大史官] 自动微言录已触发，处理 ${startFloor} 至 ${endFloor} 楼。`);
    const isInteractive = settings.historiographyAutoSummaryInteractive ?? false;
    await executeManualSummary(startFloor, endFloor, !isInteractive);
  }
}

export async function getAvailableWorldbooks() {
  return world_names.filter(name => !isScopedWorldbookName(name));
}

export async function getLoresForWorldbook(bookName) {
  if (!bookName) return [];
  try {
    const inspected = await inspectHistoriographyBook(
      bookName,
      getPreferredHistoriographyProtocol(),
    );
    if (inspected.exists
      && inspected.protocol === HISTORIOGRAPHY_PROTOCOL_SEGMENTED) {
      const manifest = inspected.validated.manifest;
      return [{
        key: inspected.manifestRecord.key,
        comment:
          t('summaryWorkflow.segmentedOption', { revision: manifest.revision, segments: manifest.segments.length, pending: manifest.tail.batches.length }),
      }];
    }
    const bookData = inspected.bookData;
    if (!bookData || !bookData.entries) return [];
    return Object.entries(bookData.entries)
      .filter(([, entry]) => !entry.disable)
      .map(([key, entry]) => ({
        key: key,
        comment: entry.comment || t('summaryWorkflow.untitledEntry'),
      }));
  } catch (error) {
    console.error(`[大史官] 检阅《${bookName}》时出错:`, error);
    return [];
  }
}

function escapeHtml(text) {
    if (!text) return '';
    return String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

export async function executeManualSummary(startFloor, endFloor, isAuto = false) {
    return new Promise(async (resolve) => {
        const toastTitle = t(isAuto ? 'summaryWorkflow.smallAuto' : 'summaryWorkflow.smallManual');
        const context = getContext();
        let operationLease;
        try {
            operationLease = await captureHistoriographyExecutionLease({
                requireCurrentTarget: true,
            });
            if (extension_settings[extensionName]?.historiographyStorageMode === SCOPED_WORLDBOOK_MODE
                && !operationLease.targetKey) throw new Error(t('summaryWorkflow.noTarget'));
        } catch (error) {
            toastr.error(
                escapeHtml(t('summaryWorkflow.smallStartFailed', { error: error.message })),
                toastTitle,
            );
            resolve(false);
            return;
        }
        let summaryProtocol = getPreferredHistoriographyProtocol();
        const promptProtocol = getPreferredHistoriographyPromptProtocol();
        try {
            const inspected = await inspectTargetHistoriography();
            if (inspected?.protocol) summaryProtocol = inspected.protocol;
            if (isScopedWorldbookTarget(operationLease.targetKey)) {
                await assertHistoriographyExecutionLease(operationLease);
            }
        } catch (error) {
            console.error('[大史官] 微言录任务启动前史册校验失败:', error);
            toastr.error(
                escapeHtml(t('summaryWorkflow.smallBlocked', { error: error.message })),
                toastTitle,
                { timeOut: 14000 },
            );
            resolve(false);
            return;
        }
        
        if (isAuto) {
            const messages = getRawMessagesForSummary(startFloor, endFloor);
            if (!messages || messages.length === 0) {
                toastr.warning(t('summaryWorkflow.noEligibleMessages'), toastTitle);
                return resolve(false);
            }
            const textToSummarize = messages.map(m => `【第 ${m.floor} 楼】 ${m.author}: ${m.content}`).join('\n');
            const sourceCoverage = await captureMicroLedgerSource(getContext, startFloor, endFloor, messages);
            const summary = await getSummary(
                textToSummarize,
                toastTitle,
                0,
                summaryProtocol,
                startFloor,
                endFloor,
                promptProtocol,
            );
            
            if (summary) {
                showSummaryModal(summary, {
                    onConfirm: async (finalSummary) => {
                        const success = await writeSummary(
                            finalSummary,
                            startFloor,
                            endFloor,
                            toastTitle,
                            summaryProtocol,
                            operationLease,
                            sourceCoverage,
                        );
                        resolve(success);
                    },
                    onRegenerate: async (summaryDialog) => {
                        summaryDialog.find('textarea').prop('disabled', true).val(t('summaryWorkflow.regenerating'));
                        const newSummary = await getSummary(
                            textToSummarize,
                            toastTitle,
                            0,
                            summaryProtocol,
                            startFloor,
                            endFloor,
                            promptProtocol,
                        );
                        summaryDialog.find('textarea').prop('disabled', false).val(newSummary || summary);
                        summaryDialog[0].showModal(); // 重新显示弹窗
                        if (!newSummary) {
                            toastr.error(t('summaryWorkflow.regenerationFailed'), t('summaryWorkflow.modelFailed'));
                        }
                    },
                    onCancel: () => {
                        toastr.info(t('summaryWorkflow.batchCancelled'), toastTitle);
                        resolve(false);
                    },
                });
            } else {
                resolve(false);
            }
            return;
        }

        const messages = getRawMessagesForSummary(startFloor, endFloor);
        if (!messages || messages.length === 0) {
            toastr.warning(t('summaryWorkflow.noValidMessages'), t('summaryWorkflow.invalidRequest'));
            return resolve(false);
        }
        const sourceCoverage = await captureMicroLedgerSource(getContext, startFloor, endFloor, messages);
        const completeInput = messages.map(m => `【第 ${m.floor} 楼】 ${m.author}: ${m.content}`).join('\n');

        const generateModalHtml = (msgList) => {
            const messageHtml = msgList.map(msg => `
                <details class="historiography-message-item" data-author-type="${msg.authorType}">
                    <summary>【第 ${msg.floor} 楼】 ${escapeHtml(msg.author)}</summary>
                    <div class="historiography-editor-container">
                        <textarea class="text_pole" data-floor="${msg.floor}">${escapeHtml(msg.content)}</textarea>
                    </div>
                </details>
            `).join('');

            return `
                <div id="historiography-preview-controls">
                    <label><input type="checkbox" id="hist-include-user" checked> ${escapeHtml(context.name1 || t('summaryWorkflow.user'))}</label>
                    <label><input type="checkbox" id="hist-include-char" checked> ${escapeHtml(context.name2 || t('summaryWorkflow.character'))}</label>
                </div>
                <div id="historiography-preview-container">${messageHtml}</div>
                <style>
                    #historiography-preview-controls { margin-bottom: 10px; display: flex; gap: 15px; }
                    #historiography-preview-container { height: 65vh; overflow-y: auto; border: 1px solid #444; padding: 5px; }
                    .historiography-message-item { margin-bottom: 5px; }
                    .historiography-message-item[hidden] { display: none; }
                    .historiography-message-item summary { cursor: pointer; padding: 5px; background-color: #333; }
                    .historiography-editor-container { padding: 10px; border: 1px solid #444; border-top: none; }
                    .historiography-editor-container textarea { height: 150px; resize: vertical; }
                </style>
            `;
        };

        const modalHtml = generateModalHtml(messages);

        showHtmlModal(t('summaryWorkflow.sourcePreview'), modalHtml, {
            okText: t('summaryWorkflow.confirmSource'),
            cancelText: t('actions.cancel'),
            onOpen: (dialog) => {
                const userCheckbox = dialog.find('#hist-include-user');
                const charCheckbox = dialog.find('#hist-include-char');
                const container = dialog.find('#historiography-preview-container');

                const updateVisibility = () => {
                    const includeUser = userCheckbox.is(':checked');
                    const includeChar = charCheckbox.is(':checked');
                    container.find('.historiography-message-item').each(function() {
                        const item = $(this);
                        const authorType = item.data('author-type');
                        const shouldBeHidden = (authorType === 'user' && !includeUser) || (authorType === 'char' && !includeChar);
                        item.toggle(!shouldBeHidden);
                    });
                };

                userCheckbox.on('change', updateVisibility);
                charCheckbox.on('change', updateVisibility);
            },
            onOk: async (dialog) => {
                const includeUser = dialog.find('#hist-include-user').is(':checked');
                const includeChar = dialog.find('#hist-include-char').is(':checked');
                
                const textToSummarize = dialog.find('.historiography-message-item')
                    .filter(function() {
                        const authorType = $(this).data('author-type');
                        if (authorType === 'user' && !includeUser) return false;
                        if (authorType === 'char' && !includeChar) return false;
                        return true;
                    })
                    .find('textarea')
                    .map(function() {
                        const floor = $(this).data('floor');
                        const author = $(this).closest('.historiography-message-item').find('summary').text().replace(`【第 ${floor} 楼】 `, '');
                        return `【第 ${floor} 楼】 ${author}: ${$(this).val()}`;
                    }).get().join('\n');

                if (!textToSummarize.trim()) {
                    toastr.error(t('summaryWorkflow.selectMessage'), t('summaryWorkflow.invalidRequest'));
                    return;
                }
                
                const dialogElement = dialog[0];
                if (dialogElement && typeof dialogElement.close === 'function') {
                    dialogElement.close();
                }
                dialog.remove();
                
                const summary = await getSummary(
                    textToSummarize,
                    toastTitle,
                    0,
                    summaryProtocol,
                    startFloor,
                    endFloor,
                    promptProtocol,
                );
                if (summary) {
                    showSummaryModal(summary, {
                        onConfirm: async (finalSummary) => {
                            const success = await writeSummary(
                                finalSummary,
                                startFloor,
                                endFloor,
                                toastTitle,
                                summaryProtocol,
                                operationLease,
                                textToSummarize === completeInput ? sourceCoverage : null,
                            );
                            resolve(success);
                        },
                        onRegenerate: async (summaryDialog) => {
                            summaryDialog.find('textarea').prop('disabled', true).val(t('summaryWorkflow.regenerating'));
                            const newSummary = await getSummary(
                                textToSummarize,
                                toastTitle,
                                0,
                                summaryProtocol,
                                startFloor,
                                endFloor,
                                promptProtocol,
                            );
                            summaryDialog.find('textarea').prop('disabled', false).val(newSummary || summary);
                            summaryDialog[0].showModal(); // 重新显示弹窗
                            if (!newSummary) {
                                toastr.error(t('summaryWorkflow.regenerationFailed'), t('summaryWorkflow.modelFailed'));
                            }
                        },
                        onCancel: () => {
                            toastr.info(t('summaryWorkflow.batchCancelled'), t('summaryWorkflow.cancelled'));
                            resolve(false);
                        },
                    });
                } else {
                    resolve(false);
                }
            },
            onCancel: () => {
                toastr.info(t('summaryWorkflow.operationCancelled'), toastTitle);
                resolve(false);
            }
        });
    });
}

function getRawMessagesForSummary(startFloor, endFloor) {
    const context = getContext();
    const chat = context.chat;
    const settings = extension_settings[extensionName];

    const historySlice = chat.slice(startFloor - 1, endFloor);
    if (historySlice.length === 0) return null;

    const userName = context.name1 || '用户';
    const characterName = context.name2 || '角色';
    
    const historiographyRuleConfig = resolveHistoriographyRuleConfig(settings);
    const useTagExtraction = historiographyRuleConfig.tagExtractionEnabled ?? false;
    const tagsToExtract = useTagExtraction ? (historiographyRuleConfig.tags || '').split(',').map(t => t.trim()).filter(Boolean) : [];
    const exclusionRules = historiographyRuleConfig.exclusionRules || [];
    const excludeUserMessages = historiographyRuleConfig.excludeUserMessages ?? false;

    const messages = historySlice.map((msg, index) => {
        if (excludeUserMessages && msg.is_user) return null;

        let content = msg.mes;

        if (useTagExtraction && tagsToExtract.length > 0) {
            const blocks = extractBlocksByTags(content, tagsToExtract);
            if (blocks.length > 0) {
                content = blocks.join('\n\n');
            }
        }

        content = applyExclusionRules(content, exclusionRules);

        if (!content.trim()) return null;

        return {
            floor: startFloor + index,
            author: msg.is_user ? userName : characterName,
            authorType: msg.is_user ? 'user' : 'char',
            content: content.trim()
        };
    }).filter(Boolean);

    return messages;
}

async function getSummary(
    formattedHistory,
    toastTitle,
    retryCount = 0,
    protocol = getPreferredHistoriographyProtocol(),
    startFloor = 0,
    endFloor = 0,
    promptProtocol = getPreferredHistoriographyPromptProtocol(),
) {
    toastr.info(t('summaryWorkflow.generating'), toastTitle);
    const settings = extension_settings[extensionName];
    const presetPrompts = await getPresetPrompts('small_summary');
    const protocolPrompts = resolveHistoriographyPrompts(
        settings,
        'small',
        promptProtocol,
    );
    
    // 获取混合排序
    let mixedOrder;
    try {
        const savedOrder = localStorage.getItem('amily2_prompt_presets_v2_mixed_order');
        if (savedOrder) {
            mixedOrder = JSON.parse(savedOrder);
        }
    } catch (e) {
        console.error("[大史官] 加载混合顺序失败:", e);
    }
    const order = getMixedOrder('small_summary') || [];

    const messages = [
        { role: 'system', content: generateRandomSeed() }
    ];
    
    // 根据混合排序添加提示词
    let promptCounter = 0; // 用于跟踪已处理的提示词数量
    let coreContentInserted = false;
    
    for (const item of order) {
        if (item.type === 'prompt') {
            // 处理普通提示词 - getPresetPrompts已经按照mixedOrder排序，直接按顺序使用
            if (presetPrompts && presetPrompts[promptCounter]) {
                messages.push(presetPrompts[promptCounter]);
                promptCounter++; // 递增计数器
            }
        } else if (item.type === 'conditional') {
            // 处理条件块
            switch (item.id) {
                case 'jailbreakPrompt':
                    if (protocolPrompts.jailbreak) {
                        messages.push({ role: "system", content: protocolPrompts.jailbreak });
                    }
                    break;
                case 'summaryPrompt':
                    if (protocolPrompts.task) {
                        messages.push({ role: "system", content: protocolPrompts.task });
                    }
                    break;
                case 'coreContent':
                    if (!coreContentInserted) {
                        messages.push({ role: 'user', content: `请严格根据以下"对话记录"中的内容进行总结，不要添加任何额外信息。\n\n<对话记录>\n${formattedHistory}\n</对话记录>` });
                        coreContentInserted = true;
                    }
                    break;
            }
        }
    }
    if (!coreContentInserted) {
        messages.push({ role: 'user', content: `请严格根据以下"对话记录"中的内容进行总结，不要添加任何额外信息。\n\n<对话记录>\n${formattedHistory}\n</对话记录>` });
    }
    messages.push({
        role: 'system',
        content: buildHistoriographyProtocolDirective({
            type: 'small',
            protocol,
            startFloor,
            endFloor,
        }),
    });

    // 历史总结统一走 NGMS slot；ngms 未配置时 callNgmsAI 自带模块名错误提示。
    // 旧 ngmsEnabled 三元式 fallback 到 main 的设计已在主 API 移除后失效。
    const summary = await callNgmsAI(messages);
    if (summary === null) return null;
    console.log('[大史官-微言录] AI回复的全部内容:', summary);
    
    if (!summary || !summary.trim()) {
        const maxRetries = settings.historiographyMaxRetries ?? 2;
        if (retryCount < maxRetries) {
            console.warn(`[大史官-微言录] AI返回空内容，正在进行第 ${retryCount + 1}/${maxRetries} 次重试...`);
            toastr.warning(t('summaryWorkflow.emptyRetry', { retry: retryCount + 1, max: maxRetries }), toastTitle);
            await new Promise(resolve => setTimeout(resolve, 3000)); // 等待3秒后重试
            return await getSummary(
                formattedHistory,
                toastTitle,
                retryCount + 1,
                protocol,
                startFloor,
                endFloor,
                promptProtocol,
            );
        } else {
            console.error(`[大史官-微言录] 达到最大重试次数 (${maxRetries})，总结失败。`);
            showModelHelp('AdditionalFeatures', t('summaryWorkflow.summaryRetriesExhausted', { max: maxRetries }), 'exampleSummaryApi');
            return null;
        }
    }
    
    return summary;
}

async function writeSummary(
    summary,
    startFloor,
    endFloor,
    toastTitle,
    expectedProtocol = getPreferredHistoriographyProtocol(),
    operationLease = null,
    sourceCoverage = null,
) {
    const settings = extension_settings[extensionName];
    const scoped = settings.historiographyStorageMode === SCOPED_WORLDBOOK_MODE;
    const linkReceipt = captureSummaryWorldbookLinkReceipt();
    const shouldWriteToLorebook = scoped || (settings.historiographyWriteToLorebook ?? true);
    const shouldIngestToRag = !scoped && (settings.historiographyIngestToRag ?? false);
    const refinementLimits = normalizeRefinementLimits(settings);
    if (!shouldWriteToLorebook && !shouldIngestToRag) {
        toastr.warning(t('summaryWorkflow.notSaved'), toastTitle);
        return true;
    }

    let targetLorebookName;
    try {
        targetLorebookName = await getTargetLorebookName();
        if (!targetLorebookName) throw new Error(t('summaryWorkflow.noTarget'));
    } catch (error) {
        toastr.error(escapeHtml(t('summaryWorkflow.targetFailed', { error: error.message })), t('summaryWorkflow.records'));
        return false;
    }

    try {
        if (operationLease) {
            await assertHistoriographyExecutionLease(operationLease, {
                targetLorebookName,
                requireCurrentTarget: true,
            });
        }
    } catch (error) {
        toastr.error(
            error?.code === 'HISTORIOGRAPHY_AUTHORIZATION_CHANGED'
                ? t('summaryWorkflow.authChanged')
                : t('summaryWorkflow.targetChanged'),
            t('summaryWorkflow.smallStale'),
            { timeOut: 12000 },
        );
        return false;
    }

    if (shouldWriteToLorebook) {
        try {
            summary = assertModelSummaryBody(summary);
        } catch (error) {
            toastr.error(
                t('summaryWorkflow.smallStructureConflict'),
                t('summaryWorkflow.smallConflict'),
                { timeOut: 12000 },
            );
            return false;
        }
    }

    const ingestMicroSummary = async () => {
        try {
            if (operationLease) {
                await assertHistoriographyExecutionLease(operationLease, {
                    targetLorebookName,
                    requireCurrentTarget: true,
                });
            }
            toastr.info(t('summaryWorkflow.vectorSending'), t('summaryWorkflow.vectors'));
            const metadata = {
                bookName: targetLorebookName,
                entryName: `微言录总结: ${startFloor}-${endFloor}楼`
            };
            const result = await ingestTextToHanlinyuan(summary, 'lorebook', metadata);
            if (operationLease) {
                await assertHistoriographyExecutionLease(operationLease, {
                    targetLorebookName,
                    requireCurrentTarget: true,
                });
            }
            if (!result.success) throw new Error(result.error);
            toastr.success(t('summaryWorkflow.vectorReceived'), t('summaryWorkflow.vectors'));
            return true;
        } catch (ragError) {
            console.error('[翰林院] 向量化处理失败:', ragError);
            showModelHelp('Hanlinyuan', t('setup.failVector'), 'exampleVectorSave');
            return false;
        }
    };

    if (shouldWriteToLorebook) {
        try {
            const currentLedger = await inspectTargetHistoriography(
                targetLorebookName,
            );
            if (operationLease) {
                await assertHistoriographyExecutionLease(operationLease, {
                    targetLorebookName,
                    requireCurrentTarget: true,
                });
            }
            if (currentLedger?.exists
                && currentLedger.protocol !== expectedProtocol) {
                const staleError = new Error(
                    '生成总结后活动史册协议已经变化，请重新生成本批总结。',
                );
                staleError.code = 'HISTORIOGRAPHY_PROTOCOL_CHANGED';
                throw staleError;
            }

            if (expectedProtocol === HISTORIOGRAPHY_PROTOCOL_SEGMENTED) {
                const positionMap = {
                    before_char: 0,
                    after_char: 1,
                    before_an: 2,
                    after_an: 3,
                    at_depth: 4,
                };
                const activation = {
                    key: String(settings.loreKeywords || '')
                        .split(',')
                        .map(key => key.trim())
                        .filter(Boolean),
                    constant: settings.loreActivationMode !== 'keyed',
                    position:
                        positionMap[settings.loreInsertionPosition] ?? 4,
                    depth: Number.parseInt(settings.loreDepth, 10) || 998,
                };
                const targetWasListed = world_names.includes(
                    scopedWorldbookName(targetLorebookName) ?? targetLorebookName,
                );
                const persistence = await appendSegmentedSummary({
                    bookName: targetLorebookName,
                    scopeKey: await getHistoriographyScopeKey(
                        targetLorebookName,
                    ),
                    summary,
                    startFloor,
                    endFloor,
                    activation,
                    maxTailTokens: refinementLimits.inputMaxTokens,
                    maxResidentTokens: getHistoriographyResidentMaxTokens(),
                    expectedManifestKey: currentLedger.manifestRecord?.key ?? null,
                    assertTarget: () => assertHistoriographyTargetLease(targetLorebookName, operationLease),
                    prepareDraft: (draft, source) => attachMicroLedgerCoverage({
                        getContext, draft, source, token: sourceCoverage, startFloor, endFloor }),
                });
                if (!persistence.committed) {
                    if (persistence.mutation?.idempotent) {
                        toastr.info(
                            t('summaryWorkflow.duplicateSmall', { start: startFloor, end: endFloor }),
                            t('summaryWorkflow.recordToastTitle', { title: toastTitle }),
                        );
                        return true;
                    }
                    if (persistence.mutation?.reason === 'tail-budget') {
                        toastr.error(
                            t('summaryWorkflow.tailBudget', persistence.mutation),
                            t('summaryWorkflow.tailLimitReached'),
                            { timeOut: 14000 },
                        );
                        return false;
                    }
                    if (persistence.mutation?.reason === 'resident-budget') {
                        toastr.error(
                            t('summaryWorkflow.residentBudget', persistence.mutation),
                            t('summaryWorkflow.residentLimitReached'),
                            { timeOut: 14000 },
                        );
                        return false;
                    }
                    return false;
                }
                if (!targetWasListed) {
                    await runHistoriographyPostCommitEffect(
                        '刷新世界书列表',
                        () => refreshWorldbookListOnly(targetLorebookName),
                    );
                }
                await linkCommittedSummaryWorldbook(targetLorebookName, linkReceipt);
                await runHistoriographyPostCommitEffect(
                    '刷新世界书编辑器',
                    () => reloadEditor(targetLorebookName),
                );
                await runHistoriographyPostCommitEffect(
                    '发布世界书更新通知',
                    () => publishHistoriographyUpdate(targetLorebookName),
                );
                await runHistoriographyPostCommitEffect(
                    '显示写入成功提示',
                    () => toastr.success(
                        t('summaryWorkflow.smallAppended'),
                        t('summaryWorkflow.recordToastTitle', { title: toastTitle }),
                    ),
                );
                await runHistoriographyPostCommitEffect(
                    '自动隐藏已总结消息',
                    () => executeAutoHide(),
                );
                await runHistoriographyPostCommitEffect(
                    '检查宏史卷编纂提醒',
                    () => maybeNotifyRefinementThreshold(),
                );
                if (shouldIngestToRag) await ingestMicroSummary();
                return true;
            }
        } catch (error) {
            console.error('[大史官] 分段史册写入前校验失败:', error);
            toastr.error(
                escapeHtml(t('summaryWorkflow.writeFailed', { error: error.message })),
                t('summaryWorkflow.records'),
                { timeOut: 12000 },
            );
            return false;
        }

        const firstLedgerAppend = appendMicroSummaryBlock(
            "",
            summary,
            startFloor,
            endFloor,
            refinementLimits.inputMaxTokens,
        );
        if (!firstLedgerAppend.fits) {
            toastr.error(
                t('summaryWorkflow.firstBudget', firstLedgerAppend),
                t('summaryWorkflow.smallTooLong'),
                { timeOut: 12000 },
            );
            return false;
        }
        try {
            let ledgerBudgetExceeded = null;

            if (operationLease) {
                await assertHistoriographyExecutionLease(operationLease, {
                    targetLorebookName,
                    requireCurrentTarget: true,
                });
            }

            console.log('[大史官-调试] 读取到的原始设置:', {
                loreActivationMode: settings.loreActivationMode,
                loreInsertionPosition: settings.loreInsertionPosition,
                loreDepth: settings.loreDepth,
                loreKeywords: settings.loreKeywords
            });

            const optionsForNewEntry = {
                keys: (settings.loreKeywords.split(",").map(k => k.trim()).filter(Boolean)),
                isConstant: settings.loreActivationMode !== 'keyed', 
                insertion_position: settings.loreInsertionPosition,
                depth: settings.loreDepth,
            };

            console.log('[大史官-调试] 构建并传递的选项:', optionsForNewEntry);

            const targetWasListed = world_names.includes(scopedWorldbookName(targetLorebookName) ?? targetLorebookName);
            const persistence = await mutateBookStrict(
                targetLorebookName,
                async (candidateBookData, source) => {
                    if (!candidateBookData.entries
                        || typeof candidateBookData.entries !== "object"
                        || Array.isArray(candidateBookData.entries)) {
                        throw new Error("目标世界书缺少有效的 entries 结构");
                    }

                    const existingEntry = Object.values(
                        candidateBookData.entries,
                    ).find(entry =>
                        entry?.comment === RUNNING_LOG_COMMENT
                        && !entry.disable);
                    const oldContent = existingEntry?.content || "";
                    const appendResult = appendMicroSummaryBlock(
                        oldContent,
                        summary,
                        startFloor,
                        endFloor,
                        refinementLimits.inputMaxTokens,
                    );
                    if (!appendResult.fits) {
                        // Cancel before persistence. Because candidateBookData
                        // is a clone, neither the host cache nor its progress
                        // seal has been modified.
                        ledgerBudgetExceeded = {
                            estimatedTokens: appendResult.estimatedTokens,
                            maxTokens: appendResult.maxTokens,
                        };
                        return { changed: false, reason: "ledger-budget" };
                    }

                    let targetEntry = existingEntry;
                    if (!targetEntry) {
                        targetEntry = createWorldInfoEntry(
                            targetLorebookName,
                            candidateBookData,
                        );
                        if (!targetEntry) {
                            throw new Error("无法创建活动史册条目");
                        }
                        const positionMap = {
                            before_char: 0,
                            after_char: 1,
                            before_an: 2,
                            after_an: 3,
                            at_depth: 4,
                        };
                        Object.assign(targetEntry, {
                            comment: RUNNING_LOG_COMMENT,
                            key: optionsForNewEntry.keys,
                            constant: optionsForNewEntry.isConstant,
                            position:
                                positionMap[
                                    optionsForNewEntry.insertion_position
                                ] ?? 4,
                            depth:
                                Number.parseInt(
                                    optionsForNewEntry.depth,
                                    10,
                                ) || 998,
                            disable: false,
                        });
                    }
                    targetEntry.content = appendResult.content;
                    await attachMicroLedgerCoverage({ getContext,
                        draft: candidateBookData, source, token: sourceCoverage, startFloor, endFloor });
                    return {
                        changed: true,
                        // Some SillyTavern versions answer a read for a
                        // missing book with { entries: {} }; world_names is
                        // the reliable signal for the post-commit list refresh.
                        createdBook: !targetWasListed,
                    };
                },
            );

            if (ledgerBudgetExceeded) {
                toastr.error(
                    t('summaryWorkflow.ledgerBudget', ledgerBudgetExceeded),
                    t('summaryWorkflow.ledgerLimitReached'),
                    { timeOut: 14000 },
                );
                return false;
            }

            if (persistence.committed) {
                // UI/list refreshes are deliberately post-commit. A rejected
                // HTTP response must leave both host cache and visible
                // progress on the previous authoritative revision.
                if (persistence.mutation?.createdBook) {
                    await runHistoriographyPostCommitEffect(
                        "刷新世界书列表",
                        () => refreshWorldbookListOnly(targetLorebookName),
                    );
                }
                await linkCommittedSummaryWorldbook(targetLorebookName, linkReceipt);
                await runHistoriographyPostCommitEffect(
                    "刷新世界书编辑器",
                    () => reloadEditor(targetLorebookName),
                );
                await runHistoriographyPostCommitEffect(
                    "发布世界书更新通知",
                    () => publishHistoriographyUpdate(targetLorebookName),
                );
                await runHistoriographyPostCommitEffect(
                    "显示写入成功提示",
                    () => toastr.success(
                        t('summaryWorkflow.ledgerUpdated'),
                        t('summaryWorkflow.recordToastTitle', { title: toastTitle }),
                    ),
                );
                await runHistoriographyPostCommitEffect(
                    "自动隐藏已总结消息",
                    () => executeAutoHide(),
                );
                await runHistoriographyPostCommitEffect(
                    "检查宏史卷合并提醒",
                    () => maybeNotifyRefinementThreshold(),
                );
                // When both destinations are enabled, the durable ledger is
                // authoritative. Only ingest after it has accepted the block,
                // so an over-budget retry cannot duplicate vector fragments.
                if (shouldIngestToRag) {
                    await ingestMicroSummary();
                }
                return true;
            } else {
                console.warn("[大史官] 严格史册写入未产生持久化提交。");
                return false;
            }

        } catch (error) {
            console.error(`[大史官] ${toastTitle}写入国史馆失败:`, error);
            toastr.error(escapeHtml(t('summaryWorkflow.recordWriteFailed', { error: error.message })), t('summaryWorkflow.records'));
            return false;
        }
    }
    // RAG-only mode has no ledger capacity/persistence dependency.
    return shouldIngestToRag ? ingestMicroSummary() : true;
}

async function executeSegmentedRefinement(
    worldbook,
    manifestKey,
    options = {},
) {
    toastr.info(
        escapeHtml(t('summaryWorkflow.segmentStarting', { worldbook })),
        t('summaryWorkflow.segmentCompilation'),
    );
    try {
        const operationLease = options.operationLease
            || await captureHistoriographyExecutionLease({
                targetLorebookName: worldbook,
                requireCurrentTarget: options.requireCurrentTarget === true,
            });
        await assertHistoriographyExecutionLease(operationLease, {
            targetLorebookName: worldbook,
            requireCurrentTarget: options.requireCurrentTarget === true,
        });
        const inspected = await inspectHistoriographyBook(
            worldbook,
            HISTORIOGRAPHY_PROTOCOL_SEGMENTED,
        );
        await assertHistoriographyExecutionLease(operationLease, {
            targetLorebookName: worldbook,
            requireCurrentTarget: options.requireCurrentTarget === true,
        });
        if (!inspected.exists
            || inspected.protocol !== HISTORIOGRAPHY_PROTOCOL_SEGMENTED
            || String(inspected.manifestRecord.key) !== String(manifestKey)) {
            throw new Error('指定的活动分段史册不存在。');
        }
        const validated = inspected.validated;
        if (validated.batches.length === 0) {
            toastr.info(t('summaryWorkflow.noPendingBatches'), t('summaryWorkflow.segmentCompilation'));
            return false;
        }

        const settings = extension_settings[extensionName];
        const limits = normalizeRefinementLimits(settings);
        const maxBlocks = normalizeSegmentMaxBlocks(
            settings.historiographySegmentMaxBlocks
            ?? DEFAULT_SEGMENT_MAX_BLOCKS,
        );
        const candidateBatches = selectOldestMicroBatches(
            validated.batches,
            maxBlocks,
        );
        const presetPrompts = await getPresetPrompts('large_summary');
        const protocolPrompts = resolveHistoriographyPrompts(
            settings,
            'large',
            getPreferredHistoriographyPromptProtocol(),
        );
        const order = getMixedOrder('large_summary') || [];
        const requestSeed = generateRandomSeed();

        const buildCandidate = count => {
            const batches = candidateBatches.slice(0, count);
            const startFloor = batches[0]?.startFloor || 0;
            const endFloor = batches.at(-1)?.endFloor || 0;
            const refinementInput = buildSegmentRefinementInput(batches);
            const messages = [{ role: 'system', content: requestSeed }];
            let promptCounter = 0;
            let coreContentInserted = false;
            for (const item of order) {
                if (item.type === 'prompt') {
                    if (presetPrompts?.[promptCounter]) {
                        messages.push(presetPrompts[promptCounter]);
                        promptCounter += 1;
                    }
                    continue;
                }
                if (item.type !== 'conditional') continue;
                switch (item.id) {
                    case 'jailbreakPrompt':
                        if (protocolPrompts.jailbreak) {
                            messages.push({
                                role: 'system',
                                content: protocolPrompts.jailbreak,
                            });
                        }
                        break;
                    case 'summaryPrompt':
                        if (protocolPrompts.task) {
                            messages.push({
                                role: 'system',
                                content: protocolPrompts.task,
                            });
                        }
                        break;
                    case 'coreContent':
                        if (!coreContentInserted) {
                            messages.push({
                                role: 'user',
                                content:
                                    `<核心处理内容>\n\n${refinementInput}\n\n</核心处理内容>`,
                            });
                            coreContentInserted = true;
                        }
                        break;
                }
            }
            if (!coreContentInserted) {
                messages.push({
                    role: 'user',
                    content:
                        `<核心处理内容>\n\n${refinementInput}\n\n</核心处理内容>`,
                });
            }
            messages.push({
                role: 'system',
                content: buildHistoriographyProtocolDirective({
                    type: 'large',
                    protocol: HISTORIOGRAPHY_PROTOCOL_SEGMENTED,
                    startFloor,
                    endFloor,
                    maxTokens: limits.activeMaxTokens,
                }),
            });
            return {
                count,
                batches,
                startFloor,
                endFloor,
                refinementInput,
                messages,
                estimatedTokens:
                    estimateHistoriographyMessagesTokens(messages),
            };
        };

        let selectedCandidate = null;
        for (let count = 1; count <= candidateBatches.length; count += 1) {
            const candidate = buildCandidate(count);
            if (candidate.estimatedTokens > limits.inputMaxTokens) break;
            selectedCandidate = candidate;
        }
        if (!selectedCandidate) {
            const oneBlock = buildCandidate(1);
            toastr.error(
                t('summaryWorkflow.segmentInputBudget', { tokens: oneBlock.estimatedTokens, max: limits.inputMaxTokens }),
                t('summaryWorkflow.singleBlockBlocked'),
                { timeOut: 14000 },
            );
            return false;
        }

        const unselectedCount =
            validated.batches.length - selectedCandidate.count;
        const sourceCoverage = await captureMacroLedgerSource(
            getContext, inspected.bookData, selectedCandidate.endFloor);
        if (unselectedCount > 0) {
            toastr.info(
                t('summaryWorkflow.segmentSelection', { count: selectedCandidate.count, start: selectedCandidate.startFloor, end: selectedCandidate.endFloor, remaining: unselectedCount }),
                t('summaryWorkflow.segmentMerge'),
                { timeOut: 10000 },
            );
        }

        const getRefinedContent = async (retryCount = 0) => {
            const content = await callNgmsAI(selectedCandidate.messages);
            if (content === null) return null;
            if (content.trim()) return content;
            const maxRetries = settings.historiographyMaxRetries ?? 2;
            if (retryCount >= maxRetries) {
                toastr.error(
                    t('summaryWorkflow.emptyAttempts', { count: maxRetries + 1 }),
                    t('summaryWorkflow.segmentFailed'),
                );
                return null;
            }
            toastr.warning(
                t('summaryWorkflow.segmentRetry', { retry: retryCount + 1, max: maxRetries }),
                t('summaryWorkflow.segmentCompilation'),
            );
            await new Promise(resolve => setTimeout(resolve, 3000));
            return getRefinedContent(retryCount + 1);
        };

        const initialContent = await getRefinedContent();
        if (!initialContent) return false;
        await assertHistoriographyExecutionLease(operationLease, {
            targetLorebookName: worldbook,
            requireCurrentTarget: options.requireCurrentTarget === true,
        });
        const capturedRevision = validated.manifest.revision;
        const capturedTailHash = validated.manifest.tail.contentHash;

        const processLoop = currentContent => {
            showSummaryModal(currentContent, {
                onConfirm: async editedText => {
                    let cleanBody;
                    try {
                        cleanBody = assertModelSummaryBody(editedText);
                    } catch {
                        toastr.error(
                            t('summaryWorkflow.segmentStructureConflict'),
                            t('summaryWorkflow.largeConflict'),
                            { timeOut: 12000 },
                        );
                        setTimeout(() => processLoop(editedText), 0);
                        return;
                    }
                    const budget = rollingSummaryFitsBudget(
                        cleanBody,
                        limits.activeMaxTokens,
                    );
                    if (!budget.fits) {
                        toastr.error(
                            t('summaryWorkflow.segmentOutputBudget', budget),
                            t('summaryWorkflow.segmentTooLong'),
                            { timeOut: 12000 },
                        );
                        setTimeout(() => processLoop(cleanBody), 0);
                        return;
                    }
                    try {
                        await assertHistoriographyExecutionLease(
                            operationLease,
                            {
                                targetLorebookName: worldbook,
                                requireCurrentTarget:
                                    options.requireCurrentTarget === true,
                            },
                        );
                        const persistence = await commitSegmentedCompaction({
                            bookName: worldbook,
                            manifestKey,
                            expectedRevision: capturedRevision,
                            expectedTailHash: capturedTailHash,
                            selectedBlockCount: selectedCandidate.count,
                            modelSummary: cleanBody,
                            maxResidentTokens:
                                getHistoriographyResidentMaxTokens(),
                            prepareDraft: (draft, source) => attachMacroLedgerCoverage({
                                draft, source, token: sourceCoverage }),
                        });
                        if (!persistence.committed) {
                            if (persistence.mutation?.reason
                                === 'resident-budget') {
                                const error = new Error(
                                    `编纂后常驻史册约 ${persistence.mutation.estimatedTokens} Token，`
                                    + `超过总上限 ${persistence.mutation.maxTokens}；`
                                    + '结果未写入，请缩短本段或先完成向量降载。',
                                );
                                error.code = 'HISTORIOGRAPHY_RESIDENT_BUDGET';
                                throw error;
                            }
                            throw new Error('分段史册事务未确认持久化。');
                        }
                        await linkCommittedSummaryWorldbook(worldbook, options.linkReceipt, { notifyOnLink: true });
                        await runHistoriographyPostCommitEffect(
                            '刷新世界书编辑器',
                            () => reloadEditor(worldbook),
                        );
                        toastr.success(
                            t('summaryWorkflow.segmentSaved', { start: selectedCandidate.startFloor, end: selectedCandidate.endFloor })
                            + (unselectedCount > 0
                                ? t('summaryWorkflow.tailRemaining', { count: unselectedCount })
                                : t('summaryWorkflow.tailCleared')),
                            t('summaryWorkflow.segmentComplete'),
                            { timeOut: 12000 },
                        );
                        const shouldVectorize =
                            document.getElementById(
                                'amily2_vectorize_summary_content',
                            )?.checked ?? false;
                        if (shouldVectorize) {
                            const segment = persistence.mutation?.segment;
                            const segmentContent =
                                persistence.mutation?.segmentContent;
                            const retainRecent =
                                extension_settings[extensionName]
                                    ?.historiographyVectorRetainRecent ?? 2;
                            const residentMaxTokens =
                                getHistoriographyResidentMaxTokens();
                            let persistedJob = null;
                            try {
                                await assertHistoriographyExecutionLease(
                                    operationLease,
                                    {
                                        targetLorebookName: worldbook,
                                        requireCurrentTarget:
                                            options.requireCurrentTarget
                                            === true,
                                    },
                                );
                                if (!segment || !segmentContent) {
                                    throw new Error(
                                        '分段提交结果缺少向量任务所需的不可变正文。',
                                    );
                                }
                                const prepared =
                                    await prepareHistoriographySegmentVectorIngestion({
                                        ledgerId: validated.manifest.ledgerId,
                                        scopeKey: validated.manifest.scopeKey,
                                        segmentId: segment.segmentId,
                                        contentHash: segment.contentHash,
                                        text: segmentContent,
                                        bookName: worldbook,
                                        startFloor: segment.startFloor,
                                        endFloor: segment.endFloor,
                                    });
                                const pending = await beginSegmentVectorIngestion({
                                    bookName: worldbook,
                                    manifestKey,
                                    segmentId: segment.segmentId,
                                    contentHash: segment.contentHash,
                                    job: prepared.job,
                                    retainRecent,
                                    residentMaxTokens,
                                });
                                persistedJob = pending.mutation?.job
                                    || prepared.job;
                                const receipt = await prepared.deliver(
                                    persistedJob,
                                );
                                await assertHistoriographyExecutionLease(
                                    operationLease,
                                    {
                                        targetLorebookName: worldbook,
                                        requireCurrentTarget:
                                            options.requireCurrentTarget
                                            === true,
                                    },
                                );
                                const completed =
                                    await completeSegmentVectorIngestion({
                                        bookName: worldbook,
                                        manifestKey,
                                        segmentId: segment.segmentId,
                                        contentHash: segment.contentHash,
                                        jobId: persistedJob.jobId,
                                        receipt,
                                        retainRecent,
                                        residentMaxTokens,
                                    });
                                await runHistoriographyPostCommitEffect(
                                    '刷新向量降载后的世界书编辑器',
                                    () => reloadEditor(worldbook),
                                );
                                toastr.success(
                                    t('summaryWorkflow.segmentVerified', { count: receipt.count, loaded: completed.mutation?.retention?.loadedCount ?? '?' }),
                                    t('summaryWorkflow.vectorReceipt'),
                                );
                            } catch (error) {
                                console.warn(
                                    '[大史官] 宏史卷向量摄取未完成，分段保持加载:',
                                    error,
                                );
                                try {
                                    if (isHistoriographyOperationInvalidation(
                                        error,
                                    )) throw error;
                                    if (segment) {
                                        await failSegmentVectorIngestion({
                                            bookName: worldbook,
                                            manifestKey,
                                            segmentId: segment.segmentId,
                                            contentHash: segment.contentHash,
                                            jobId: persistedJob?.jobId || null,
                                            errorCode: error?.code,
                                            retainRecent,
                                            residentMaxTokens,
                                        });
                                        await runHistoriographyPostCommitEffect(
                                            '刷新向量失败状态',
                                            () => reloadEditor(worldbook),
                                        );
                                    }
                                } catch (stateError) {
                                    if (isHistoriographyOperationInvalidation(
                                        stateError,
                                    )) {
                                        toastr.warning(
                                            t('summaryWorkflow.vectorLeaseChanged'),
                                            t('summaryWorkflow.largeStale'),
                                            { timeOut: 12000 },
                                        );
                                        return;
                                    }
                                    console.warn(
                                        '[大史官] 记录向量重试状态失败:',
                                        stateError,
                                    );
                                }
                                toastr.warning(
                                    t('summaryWorkflow.vectorRetained'),
                                    t('summaryWorkflow.vectorRetryPending'),
                                    { timeOut: 12000 },
                                );
                            }
                        }
                    } catch (error) {
                        console.error('[大史官] 分段编纂提交失败:', error);
                        const stale = error?.code
                            === 'HISTORIOGRAPHY_STALE_LEDGER';
                        toastr.error(
                            stale
                                ? t('summaryWorkflow.segmentStale')
                                : escapeHtml(t('summaryWorkflow.segmentSaveFailed', { error: error.message })),
                            t(stale ? 'summaryWorkflow.recordChanged' : 'summaryWorkflow.segmentMergeFailed'),
                            { timeOut: 14000 },
                        );
                    }
                },
                onRegenerate: async dialog => {
                    dialog.find('textarea')
                        .prop('disabled', true)
                        .val(t('summaryWorkflow.regenerating'));
                    try {
                        await assertHistoriographyExecutionLease(
                            operationLease,
                            {
                                targetLorebookName: worldbook,
                                requireCurrentTarget:
                                    options.requireCurrentTarget === true,
                            },
                        );
                    } catch (error) {
                        dialog.find('textarea')
                            .prop('disabled', false)
                            .val(currentContent);
                        toastr.error(escapeHtml(error.message), t('summaryWorkflow.largeStale'));
                        return;
                    }
                    const regenerated = await getRefinedContent();
                    if (regenerated) {
                        try {
                            await assertHistoriographyExecutionLease(
                                operationLease,
                                {
                                    targetLorebookName: worldbook,
                                    requireCurrentTarget:
                                        options.requireCurrentTarget === true,
                                },
                            );
                        } catch (error) {
                            dialog.find('textarea')
                                .prop('disabled', false)
                                .val(currentContent);
                            toastr.error(escapeHtml(error.message), t('summaryWorkflow.largeStale'));
                            return;
                        }
                    }
                    dialog.find('textarea')
                        .prop('disabled', false)
                        .val(regenerated || currentContent);
                    dialog[0].showModal();
                    if (!regenerated) {
                        toastr.error(
                            t('summaryWorkflow.regenerationFailed'),
                            t('summaryWorkflow.modelFailed'),
                        );
                    }
                },
                onCancel: () => toastr.info(
                    t('summaryWorkflow.segmentCancelled'),
                    t('summaryWorkflow.cancelled'),
                ),
            });
        };
        processLoop(initialContent);
        return true;
    } catch (error) {
        console.error('[大史官] 分段编纂任务失败:', error);
        toastr.error(
            escapeHtml(t('summaryWorkflow.segmentReadFailed', { error: error.message })),
            t('summaryWorkflow.records'),
            { timeOut: 12000 },
        );
        return false;
    }
}

export async function executeRefinement(worldbook, loreKey, options = {}) {
    const linkReceipt = captureSummaryWorldbookLinkReceipt();
    let operationLease;
    try {
        operationLease = options.operationLease
            || await captureHistoriographyExecutionLease({
                targetLorebookName: worldbook,
                requireCurrentTarget: options.requireCurrentTarget === true,
            });
        await assertHistoriographyExecutionLease(operationLease, {
            targetLorebookName: worldbook,
            requireCurrentTarget: options.requireCurrentTarget === true,
        });
        const inspected = await inspectHistoriographyBook(
            worldbook,
            getPreferredHistoriographyProtocol(),
        );
        if (inspected.exists
            && inspected.protocol === HISTORIOGRAPHY_PROTOCOL_SEGMENTED
            && String(inspected.manifestRecord.key) === String(loreKey)) {
            return executeSegmentedRefinement(worldbook, loreKey, {
                ...options,
                operationLease,
                linkReceipt,
            });
        }
    } catch (error) {
        console.error('[大史官] 识别史册协议失败:', error);
        toastr.error(escapeHtml(t('summaryWorkflow.protocolFailed', { error: error.message })), t('summaryWorkflow.records'));
        return false;
    }
    toastr.info(escapeHtml(t('summaryWorkflow.rollingStarting', { worldbook })), t('summaryWorkflow.rollingMerge'));

    try {
        const bookData = await loadWorldInfo(worldbook);
        const entry = bookData?.entries[loreKey];
        if (!entry) {
            toastr.error(t('summaryWorkflow.entryMissing'), t('summaryWorkflow.invalidRequest'));
            return;
        }

        const originalContent = String(entry.content || '');
        const originalEntrySnapshot = Object.freeze({
            loreKey: String(loreKey),
            key: JSON.stringify(entry.key ?? []),
            uid: String(entry.uid ?? loreKey),
            comment: String(entry.comment ?? ''),
            disable: Boolean(entry.disable),
            content: originalContent,
        });
        const settings = extension_settings[extensionName];
        const limits = normalizeRefinementLimits(settings);
        const protocolPrompts = resolveHistoriographyPrompts(
            settings,
            'large',
            getPreferredHistoriographyPromptProtocol(),
        );
        const parsedLedger = parseLedgerForRefinement(originalContent);
        if (parsedLedger.reason === 'legacy-vector-placeholder') {
            toastr.error(
                t('summaryWorkflow.legacyPlaceholder'),
                t('summaryWorkflow.restoreTextFirst'),
                { timeOut: 16000 },
            );
            return;
        }
        if (!parsedLedger.valid) {
            toastr.error(t('summaryWorkflow.missingSeal'), t('summaryWorkflow.structureInvalid'));
            return;
        }
        if (!parsedLedger.pendingMicroContent.trim()
            || parsedLedger.pendingBlockCount <= 0) {
            toastr.warning(t('summaryWorkflow.noNewContent'), t('summaryWorkflow.nothingNew'));
            return;
        }

        const presetPrompts = await getPresetPrompts('large_summary');

        const order = getMixedOrder('large_summary') || [];
        const requestSeed = generateRandomSeed();

        const buildRefinementMessages = (
            refinementInput,
            selectedBlockCount,
        ) => {
            const selectedEndFloor =
                parsedLedger.pendingBlocks[selectedBlockCount - 1]?.endFloor
                || parsedLedger.compiledFloor
                || 0;
            const messages = [{ role: 'system', content: requestSeed }];
            let promptCounter = 0;
            let coreContentInserted = false;

            for (const item of order) {
                if (item.type === 'prompt') {
                    if (presetPrompts && presetPrompts[promptCounter]) {
                        messages.push(presetPrompts[promptCounter]);
                        promptCounter++;
                    }
                    continue;
                }
                if (item.type !== 'conditional') continue;
                switch (item.id) {
                    case 'jailbreakPrompt':
                        if (protocolPrompts.jailbreak) {
                            messages.push({ role: "system", content: protocolPrompts.jailbreak });
                        }
                        break;
                    case 'summaryPrompt':
                        if (protocolPrompts.task) {
                            messages.push({ role: "system", content: protocolPrompts.task });
                        }
                        break;
                    case 'coreContent':
                        if (!coreContentInserted) {
                            messages.push({
                                role: "user",
                                content:
                                    `<核心处理内容>\n\n${refinementInput}\n\n</核心处理内容>`,
                            });
                            coreContentInserted = true;
                        }
                        break;
                }
            }

            // Imported/legacy prompt orders may omit coreContent or contain it
            // repeatedly. The evidence is mandatory and appears exactly once.
            if (!coreContentInserted) {
                messages.push({
                    role: "user",
                    content:
                        `<核心处理内容>\n\n${refinementInput}\n\n</核心处理内容>`,
                });
            }
            messages.push({
                role: "system",
                content: buildHistoriographyProtocolDirective({
                    type: 'large',
                    protocol: HISTORIOGRAPHY_PROTOCOL_LEGACY,
                    startFloor: 1,
                    endFloor: selectedEndFloor,
                    maxTokens: limits.activeMaxTokens,
                }),
            });
            return messages;
        };

        const buildCandidate = selectedBlockCount => {
            const refinementInput = buildRollingRefinementInput(
                parsedLedger,
                selectedBlockCount,
            );
            const messages = buildRefinementMessages(
                refinementInput,
                selectedBlockCount,
            );
            return {
                selectedBlockCount,
                refinementInput,
                messages,
                estimatedTokens:
                    estimateHistoriographyMessagesTokens(messages),
            };
        };

        const fixedCandidate = buildCandidate(0);
        if (fixedCandidate.estimatedTokens > limits.inputMaxTokens) {
            toastr.error(
                t('summaryWorkflow.fixedInputBudget', { tokens: fixedCandidate.estimatedTokens, max: limits.inputMaxTokens }),
                t('summaryWorkflow.fixedInputTooLong'),
                { timeOut: 14000 },
            );
            return;
        }

        // Input size grows monotonically with each oldest pending block, so a
        // binary search selects the largest safe prefix without ever skipping
        // older evidence.
        let low = 1;
        let high = parsedLedger.pendingBlockCount;
        let selectedCandidate = null;
        while (low <= high) {
            const middle = Math.floor((low + high) / 2);
            const candidate = buildCandidate(middle);
            if (candidate.estimatedTokens <= limits.inputMaxTokens) {
                selectedCandidate = candidate;
                low = middle + 1;
            } else {
                high = middle - 1;
            }
        }
        if (!selectedCandidate) {
            const oneBlockCandidate = buildCandidate(1);
            toastr.error(
                t('summaryWorkflow.rollingInputBudget', { tokens: oneBlockCandidate.estimatedTokens, max: limits.inputMaxTokens }),
                t('summaryWorkflow.singleRollingBlocked'),
                { timeOut: 14000 },
            );
            return;
        }

        const selectedBlockCount = selectedCandidate.selectedBlockCount;
        const sourceCoverage = await captureMacroLedgerSource(getContext, bookData,
            parsedLedger.pendingBlocks[selectedBlockCount - 1].endFloor);
        const remainingBlockCount =
            parsedLedger.pendingBlockCount - selectedBlockCount;
        const messages = selectedCandidate.messages;
        if (remainingBlockCount > 0) {
            toastr.info(
                t('summaryWorkflow.rollingSelection', { count: selectedBlockCount, remaining: remainingBlockCount }),
                t('summaryWorkflow.rollingPartial'),
                { timeOut: 10000 },
            );
        }

        const getRefinedContent = async (retryCount = 0) => {
            toastr.info(t('summaryWorkflow.refining'), t('summaryWorkflow.rollingMerge'));
            // 历史总结统一走 NGMS slot；ngms 未配置时 callNgmsAI 自带错误提示。
            const content = await callNgmsAI(messages);
            if (content === null) return null;
            
            if (!content || !content.trim()) {
                const maxRetries = settings.historiographyMaxRetries ?? 2;
                if (retryCount < maxRetries) {
                    console.warn(`[大史官-宏史卷重铸] AI返回空内容，正在进行第 ${retryCount + 1}/${maxRetries} 次重试...`);
                    toastr.warning(t('summaryWorkflow.emptyRetry', { retry: retryCount + 1, max: maxRetries }), t('summaryWorkflow.rollingMerge'));
                    await new Promise(resolve => setTimeout(resolve, 3000));
                    return await getRefinedContent(retryCount + 1);
                } else {
                    console.error(`[大史官-宏史卷重铸] 达到最大重试次数 (${maxRetries})，重铸失败。`);
                    toastr.error(t('summaryWorkflow.mergeRetriesExhausted', { max: maxRetries }), t('summaryWorkflow.rollingMergeFailed'));
                    return null;
                }
            }
            return content;
        };

        const initialRefinedContent = await getRefinedContent();
        if (!initialRefinedContent) {
            return; // 错误提示已在 getRefinedContent 中处理
        }
        await assertHistoriographyExecutionLease(operationLease, {
            targetLorebookName: worldbook,
            requireCurrentTarget: options.requireCurrentTarget === true,
        });

        const processLoop = async (currentRefinedContent) => {
            showSummaryModal(currentRefinedContent, {
                onConfirm: async (editedText) => {
                    if (containsReservedLedgerStructure(editedText)) {
                        toastr.error(
                            t('summaryWorkflow.rollingStructureConflict'),
                            t('summaryWorkflow.largeConflict'),
                            { timeOut: 12000 },
                        );
                        setTimeout(() => processLoop(editedText), 0);
                        return;
                    }
                    const budgetResult = rollingLedgerFitsBudget(
                        editedText,
                        parsedLedger,
                        limits.activeMaxTokens,
                        selectedBlockCount,
                    );
                    if (!budgetResult.fits) {
                        toastr.error(
                            t('summaryWorkflow.rollingOutputBudget', budgetResult),
                            t('summaryWorkflow.largeTooLong'),
                            { timeOut: 12000 },
                        );
                        // showSummaryModal closes the current dialog after
                        // onConfirm returns. Reopen on the next task so two
                        // modal dialogs never contend for the top layer.
                        setTimeout(() => processLoop(editedText), 0);
                        return;
                    }

                    const finalContent = budgetResult.content;
                    if (!finalContent) {
                        toastr.error(t('summaryWorkflow.rollingBuildFailed'), t('summaryWorkflow.mergeFailed'));
                        return;
                    }

                    try {
                        await assertHistoriographyExecutionLease(
                            operationLease,
                            {
                                targetLorebookName: worldbook,
                                requireCurrentTarget:
                                    options.requireCurrentTarget === true,
                            },
                        );
                        await withLoreLock(
                            `rollingRefinement(${worldbook}:${loreKey})`,
                            async () => {
                                await assertHistoriographyExecutionLease(
                                    operationLease,
                                    {
                                        targetLorebookName: worldbook,
                                        requireCurrentTarget:
                                            options.requireCurrentTarget
                                            === true,
                                    },
                                );
                                // The user may leave the preview open while
                                // another summary is appended. Re-read under
                                // the same write lock used for the final save,
                                // otherwise another queued writer could slip
                                // between the comparison and replacement.
                                const latestBookData = await loadWorldInfo(worldbook);
                                await assertHistoriographyExecutionLease(
                                    operationLease,
                                    {
                                        targetLorebookName: worldbook,
                                        requireCurrentTarget:
                                            options.requireCurrentTarget
                                            === true,
                                    },
                                );
                                const latestEntry = latestBookData?.entries?.[loreKey];
                                const latestActiveLoreKey = Object.keys(
                                    latestBookData?.entries || {},
                                ).find(key =>
                                    latestBookData.entries[key].comment
                                        === RUNNING_LOG_COMMENT
                                    && !latestBookData.entries[key].disable);
                                if (!latestEntry
                                    || String(loreKey)
                                        !== originalEntrySnapshot.loreKey
                                    || (options.requireCurrentTarget
                                        && String(latestActiveLoreKey ?? '')
                                            !== originalEntrySnapshot.loreKey)
                                    || JSON.stringify(latestEntry.key ?? [])
                                        !== originalEntrySnapshot.key
                                    || String(latestEntry.uid ?? loreKey)
                                        !== originalEntrySnapshot.uid
                                    || String(latestEntry.comment ?? '')
                                        !== originalEntrySnapshot.comment
                                    || Boolean(latestEntry.disable)
                                        !== originalEntrySnapshot.disable
                                    || String(latestEntry.content || '')
                                        !== originalEntrySnapshot.content) {
                                    const staleError = new Error(
                                        "预览期间活动史册已发生变化",
                                    );
                                    staleError.code = "HISTORIOGRAPHY_STALE_LEDGER";
                                    throw staleError;
                                }

                                const candidateBookData =
                                    structuredClone(latestBookData);
                                const candidateEntry =
                                    candidateBookData?.entries?.[loreKey];
                                if (!candidateEntry) {
                                    throw new Error("无法建立独立的史册候选草稿");
                                }
                                // Fail closed: the byte-for-byte source ledger
                                // and the rolling replacement are persisted in
                                // one book save.
                                const archiveEntry =
                                    createWorldInfoEntry(
                                        worldbook,
                                        candidateBookData,
                                    );
                                if (!archiveEntry) {
                                    throw new Error("无法创建重铸前正本存档条目");
                                }
                                const oldFloorLabel = parsedLedger.compiledFloor > 0
                                    ? `原宏史卷至${parsedLedger.compiledFloor}楼`
                                    : "首次重铸";
                                const archiveTimestamp = new Date()
                                    .toISOString()
                                    .replace(/[:.]/g, "-")
                                    .slice(0, 19);
                                archiveEntry.comment =
                                    `${RUNNING_LOG_COMMENT}_归档_${archiveTimestamp}_重铸前正本_`
                                    + `1-${parsedLedger.totalFloors}楼（${oldFloorLabel}）`;
                                archiveEntry.content = originalContent;
                                archiveEntry.disable = true;
                                archiveEntry.constant = false;
                                archiveEntry.key = [];

                                candidateEntry.content = finalContent;
                                await attachMacroLedgerCoverage({
                                    draft: candidateBookData, source: latestBookData, token: sourceCoverage });
                                const persistence = await saveBookStrictUnlocked(
                                    worldbook,
                                    candidateBookData,
                                    { sourceData: latestBookData },
                                );
                                if (persistence !== true && persistence?.committed !== true) {
                                    throw new Error(t('summaryWorkflow.transferNotSaved'));
                                }
                            },
                        );
                        await linkCommittedSummaryWorldbook(worldbook, linkReceipt, { notifyOnLink: true });
                        reloadEditor(worldbook);
                        toastr.success(
                            escapeHtml(t('summaryWorkflow.rollingSaved', { worldbook }))
                            + (remainingBlockCount > 0
                                ? t('summaryWorkflow.rollingRemaining', { count: remainingBlockCount })
                                : t('summaryWorkflow.rollingAllMerged')),
                            t('summaryWorkflow.rollingComplete'),
                            { timeOut: 10000 },
                        );

                        const shouldVectorize =
                            document.getElementById('amily2_vectorize_summary_content')?.checked
                            ?? false;
                        if (shouldVectorize && parsedLedger.existingRollingContent) {
                            try {
                                await assertHistoriographyExecutionLease(
                                    operationLease,
                                    {
                                        targetLorebookName: worldbook,
                                        requireCurrentTarget:
                                            options.requireCurrentTarget
                                            === true,
                                    },
                                );
                                const fingerprint = await fingerprintText(
                                    parsedLedger.existingRollingContent,
                                );
                                if (vectorizedRollingContentFingerprints.has(
                                    fingerprint,
                                )) {
                                    toastr.info(
                                        t('summaryWorkflow.vectorDuplicate'),
                                        t('summaryWorkflow.vectors'),
                                    );
                                    return;
                                }
                                toastr.info(
                                    t('summaryWorkflow.vectorOldSending', { floor: parsedLedger.compiledFloor }),
                                    t('summaryWorkflow.vectors'),
                                );
                                const ingestResult = await ingestTextToHanlinyuan(
                                    parsedLedger.existingRollingContent,
                                    "lorebook",
                                    {
                                        bookName: worldbook,
                                        entryName:
                                            `宏史卷总结: 1-${parsedLedger.compiledFloor}楼 [${fingerprint}]`,
                                    },
                                );
                                await assertHistoriographyExecutionLease(
                                    operationLease,
                                    {
                                        targetLorebookName: worldbook,
                                        requireCurrentTarget:
                                            options.requireCurrentTarget
                                            === true,
                                    },
                                );
                                if (!ingestResult.success || !(ingestResult.count > 0)) {
                                    throw new Error(
                                        ingestResult.error
                                        || `向量化未产生条目（count=${ingestResult.count ?? 0}）`,
                                    );
                                }
                                vectorizedRollingContentFingerprints.add(
                                    fingerprint,
                                );
                                toastr.success(
                                    t('summaryWorkflow.vectorOldReceived', { count: ingestResult.count }),
                                    t('summaryWorkflow.vectors'),
                                );
                            } catch (error) {
                                // Active rolling summary and disabled source
                                // archive are already durable. Vector storage
                                // is optional cache, so failure never rolls
                                // back or deletes either source.
                                console.error("[大史官-宏史卷向量化] 失败:", error);
                                toastr.warning(
                                    escapeHtml(t('summaryWorkflow.optionalVectorFailed', { error: error.message })),
                                    t('summaryWorkflow.vectors'),
                                    { timeOut: 10000 },
                                );
                            }
                        }
                    } catch (error) {
                        if (isHistoriographyOperationInvalidation(error)) {
                            toastr.warning(
                                error?.code
                                    === 'HISTORIOGRAPHY_AUTHORIZATION_CHANGED'
                                    ? t('summaryWorkflow.previewAuthChanged')
                                    : t('summaryWorkflow.previewTargetChanged'),
                                t('summaryWorkflow.largeStale'),
                                { timeOut: 10000 },
                            );
                            return;
                        }
                        console.error("[大史官-宏史卷存档] 写入失败:", error);
                        toastr.error(
                            escapeHtml(t('summaryWorkflow.rollingSaveFailed', { error: error.message })),
                            t('summaryWorkflow.largeSaveFailed'),
                            { timeOut: 12000 },
                        );
                    }
                },
                onRegenerate: async (dialog) => {
                    dialog.find('textarea').prop('disabled', true).val(t('summaryWorkflow.regenerating'));
                    try {
                        await assertHistoriographyExecutionLease(
                            operationLease,
                            {
                                targetLorebookName: worldbook,
                                requireCurrentTarget:
                                    options.requireCurrentTarget === true,
                            },
                        );
                    } catch (error) {
                        dialog.find('textarea')
                            .prop('disabled', false)
                            .val(currentRefinedContent);
                        toastr.error(escapeHtml(error.message), t('summaryWorkflow.largeStale'));
                        return;
                    }
                    const newContent = await getRefinedContent();
                    if (newContent) {
                        try {
                            await assertHistoriographyExecutionLease(
                                operationLease,
                                {
                                    targetLorebookName: worldbook,
                                    requireCurrentTarget:
                                        options.requireCurrentTarget === true,
                                },
                            );
                        } catch (error) {
                            dialog.find('textarea')
                                .prop('disabled', false)
                                .val(currentRefinedContent);
                            toastr.error(escapeHtml(error.message), t('summaryWorkflow.largeStale'));
                            return;
                        }
                    }
                    dialog.find('textarea').prop('disabled', false).val(newContent || currentRefinedContent);
                    dialog[0].showModal(); // 重新显示弹窗
                    if (!newContent) {
                        toastr.error(t('summaryWorkflow.regenerationFailed'), t('summaryWorkflow.modelFailed'));
                    }
                },
                onCancel: () => {
                    toastr.info(t('summaryWorkflow.rollingCancelled'), t('summaryWorkflow.cancelled'));
                },
            });
        };

        await processLoop(initialRefinedContent);

    } catch (error) {
        console.error("[大史官] 重铸任务失败:", error);
        toastr.error(escapeHtml(t('summaryWorkflow.rollingFailed', { error: error.message })), t('summaryWorkflow.records'));
    }
}

export async function executeActiveLedgerRefinement() {
    try {
        const status = await getActiveLedgerRefinementStatus();
        if (!status.available || !status.targetLorebookName || !status.loreKey) {
            toastr.warning(
                t('summaryWorkflow.noActiveLedger'),
                t('summaryWorkflow.rollingMerge'),
            );
            return false;
        }
        if (status.parsed?.reason === 'legacy-vector-placeholder') {
            toastr.error(
                t('summaryWorkflow.activePlaceholder'),
                t('summaryWorkflow.restoreTextFirst'),
                { timeOut: 16000 },
            );
            return false;
        }
        if (!status.parsed?.valid) {
            toastr.error(t('summaryWorkflow.activeMissingSeal'), t('summaryWorkflow.structureInvalid'));
            return false;
        }
        if (!status.parsed.pendingMicroContent.trim()) {
            toastr.info(t('summaryWorkflow.noNewBlocks'), t('summaryWorkflow.rollingMerge'));
            return false;
        }
        await executeRefinement(
            status.targetLorebookName,
            status.loreKey,
            { requireCurrentTarget: true },
        );
        return true;
    } catch (error) {
        console.error("[大史官] 无法打开当前活动史册重铸:", error);
        toastr.error(escapeHtml(t('summaryWorkflow.activeReadFailed', { error: error.message })), t('summaryWorkflow.rollingMerge'));
        return false;
    }
}

export async function executeExpedition() {
    if (isExpeditionRunning) {
        toastr.info(t('summaryWorkflow.catchupRunning'), t('summaryWorkflow.summary'));
        return;
    }

    isExpeditionRunning = true;
    manualStopRequested = false;
    document.dispatchEvent(new CustomEvent('amily2-expedition-state-change', { detail: { isRunning: true } }));

    try {
        const settings = extension_settings[extensionName];
        const context = getContext();

        const targetLorebookName = await getTargetLorebookName();
        if (!targetLorebookName) throw new Error(t('summaryWorkflow.noTarget'));
        const expeditionLease = await captureHistoriographyExecutionLease({ targetLorebookName });

        const summarizedCount = await readGoldenLedgerProgress(targetLorebookName);
        const retentionCount = settings.historiographyRetentionCount ?? 5;
        const totalHistory = context.chat.length;
        const summarizableLength = totalHistory - retentionCount;
        const remainingHistory = summarizableLength - summarizedCount;

        if (remainingHistory <= 0) {
            toastr.info(t('summaryWorkflow.upToDate'), t('summaryWorkflow.summary'));
            isExpeditionRunning = false;
            document.dispatchEvent(new CustomEvent('amily2-expedition-state-change', { detail: { isRunning: false, manualStop: false } }));
            return;
        }

        const batchSize = settings.historiographySmallTriggerThreshold;
        const totalBatches = Math.ceil(remainingHistory / batchSize);
        toastr.info(t('summaryWorkflow.catchupStarting', { floors: remainingHistory, batches: totalBatches }), t('summaryWorkflow.start'));
        let currentProgress = summarizedCount;

        for (let i = 0; i < totalBatches; i++) {
            await assertHistoriographyExecutionLease(expeditionLease);
            if (manualStopRequested) {
                toastr.warning(t('summaryWorkflow.catchupPaused'), t('summaryWorkflow.summary'));
                break;
            }

            const startFloor = currentProgress + 1;
            const endFloor = Math.min(currentProgress + batchSize, summarizableLength);
            const toastTitle = t('summaryWorkflow.catchupProgress', { index: i + 1, total: totalBatches });

            const delay = 2000;
            if (i > 0) {
                toastr.info(t('summaryWorkflow.preparingBatch', { index: i + 1, seconds: delay / 1000 }), toastTitle);
                await new Promise(resolve => setTimeout(resolve, delay));
            }
            await assertHistoriographyExecutionLease(expeditionLease);

            if (manualStopRequested) {
                toastr.warning(t('summaryWorkflow.preparationPaused'), t('summaryWorkflow.summary'));
                break;
            }

            const success = await executeManualSummary(startFloor, endFloor, false);
            if (success) {
                currentProgress = endFloor;
            } else {
                toastr.warning(t('summaryWorkflow.batchFailed', { index: i + 1 }), t('summaryWorkflow.summary'));
                manualStopRequested = true;
                break;
            }
        }

        if(!manualStopRequested) {
             toastr.success(t('summaryWorkflow.catchupComplete'), t('summaryWorkflow.start'));
        }

    } catch (error) {
        console.error("[大史官-补全失败]", error);
        toastr.error(t('summaryWorkflow.catchupFailed'), t('summaryWorkflow.summary'));
    } finally {
        isExpeditionRunning = false;
        document.dispatchEvent(new CustomEvent('amily2-expedition-state-change', { detail: { isRunning: false, manualStop: manualStopRequested } }));
    }
}

export function stopExpedition() {
    if (isExpeditionRunning) {
        manualStopRequested = true;
        toastr.info(t('summaryWorkflow.stopRequested'), t('summaryWorkflow.summary'));
    } else {
        toastr.warning(t('summaryWorkflow.noCatchup'), t('summaryWorkflow.summary'));
    }
}

export async function executeCompilation(worldbook, loreKeys) {
    if (!Array.isArray(loreKeys) || loreKeys.length === 0) {
        toastr.warning(t('summaryWorkflow.noCompilationEntries'), t('summaryWorkflow.requestUnclear'));
        return { success: false, error: "No lore keys provided." };
    }

    toastr.info(escapeHtml(t('summaryWorkflow.compilationStarting', { worldbook, count: loreKeys.length })), t('summaryWorkflow.vectorIngestion'));
    let totalSuccessCount = 0;
    let totalVectorCount = 0;
    let errors = [];

    try {
        const bookData = await loadWorldInfo(worldbook);
        if (!bookData || !bookData.entries) {
            throw new Error(`无法加载书库《${worldbook}》的数据。`);
        }

        for (const loreKey of loreKeys) {
            const entry = bookData.entries[loreKey];
            if (!entry) {
                errors.push(`条目【${loreKey}】未找到。`);
                continue;
            }

            const contentToIngest = entry.content;
            if (!contentToIngest.trim()) {
                errors.push(`条目【${entry.comment || loreKey}】内容为空。`);
                continue;
            }

            const metadata = {
                bookName: worldbook,
                entryName: entry.comment || loreKey
            };

            try {
                const ingestResult = await ingestTextToHanlinyuan(contentToIngest, 'lorebook', metadata);
                if (ingestResult.success) {
                    totalSuccessCount++;
                    totalVectorCount += ingestResult.count;
                } else {
                    errors.push(`条目【${entry.comment || loreKey}】处理失败: ${ingestResult.error}`);
                }
            } catch (ingestError) {
                errors.push(`条目【${entry.comment || loreKey}】处理时发生严重错误: ${ingestError.message}`);
            }
        }

        let finalMessage = t('summaryWorkflow.compilationReport', { success: totalSuccessCount, total: loreKeys.length, vectors: totalVectorCount });
        if (errors.length > 0) {
            finalMessage += t('summaryWorkflow.compilationErrors', { errors: errors.join('\n- ') });
            toastr.warning(t('summaryWorkflow.compilationPartial'), t('summaryWorkflow.vectors'));
            console.warn("[翰林院] 批量编纂错误详情:", errors);
        } else {
            toastr.success(t('summaryWorkflow.compilationComplete', { count: totalVectorCount }), t('summaryWorkflow.vectors'));
        }

        return { 
            success: errors.length === 0, 
            content: finalMessage,
            totalSuccess: totalSuccessCount,
            totalVectors: totalVectorCount,
            errors: errors
        };

    } catch (error) {
        console.error("[翰林院] 批量条目入库失败:", error);
        toastr.error(escapeHtml(t('summaryWorkflow.compilationFailed', { error: error.message })), t('summaryWorkflow.vectors'));
        return { success: false, error: error.message };
    }
}

// ========== 史册归档与回溯系统 ==========

// 渐进记忆远带复用同一套金账定位（settings.lorebookTarget 语义唯一信源），故导出
export async function getTargetLorebookName() {
    const settings = extension_settings[extensionName];
    const context = getContext();
    if (settings.historiographyStorageMode === 'chat') return chatLedgerTarget(context);
    if (settings.historiographyStorageMode === SCOPED_WORLDBOOK_MODE) return resolveScopedWorldbookTarget(context, world_names);
    let targetLorebookName = null;
    switch (settings.lorebookTarget) {
        case "character_main":
            targetLorebookName = characters[context.characterId]?.data?.extensions?.world;
            break;
        case "dedicated":
            const chatIdentifier = await getChatIdentifier();
            targetLorebookName = `Amily2-Lore-${chatIdentifier}`;
            break;
    }
    return targetLorebookName;
}

const chatCopyPreviews = new WeakMap();

async function prepareWorldbookCopy(source, target, mode) {
    if (mode === 'background') {
        const background = await createCardSummarySnapshot(source);
        return {
            book: { entries: {}, background },
            floor: 0,
            sourceHash: await hashHistoriographyText(JSON.stringify(source)),
        };
    }
    return prepareChatLedgerCopy(source, target);
}

export async function previewWorldbookToChat(sourceBookName, { mode = 'progress' } = {}) {
    const target = await getTargetLorebookName();
    if ((!isChatLedgerTarget(target) && !isScopedWorldbookTarget(target))
        || isScopedWorldbookName(sourceBookName) || !world_names.includes(sourceBookName)) {
        throw new Error(t('summaryWorkflow.chatModeRequired'));
    }
    if (mode !== 'progress' && mode !== 'background') throw new Error(t('summaryWorkflow.previewRequired'));
    const lease = await captureHistoriographyExecutionLease({ targetLorebookName: target });
    const source = await loadBookFresh(sourceBookName);
    const copy = await prepareWorldbookCopy(source, target, mode);
    await assertHistoriographyExecutionLease(lease);
    if (copy.floor > getContext().chat.length) throw new Error(t('summaryWorkflow.copyFloorTooHigh'));
    const preview = Object.freeze({ sourceBookName, target, mode, floor: copy.floor,
        sourceHash: copy.sourceHash, text: Object.values(copy.book.background?.entries ?? copy.book.entries)
            .filter(entry => !entry.disable).map(entry => entry.content).join('\n\n') });
    chatCopyPreviews.set(preview, lease);
    return preview;
}

export async function copyWorldbookToChat(preview) {
    const lease = chatCopyPreviews.get(preview);
    if (!lease) throw new Error(t('summaryWorkflow.previewRequired'));
    await assertHistoriographyExecutionLease(lease);
    const result = await mutateBookStrict(preview.target, async draft => {
        await assertHistoriographyExecutionLease(lease);
        const source = await loadBookFresh(preview.sourceBookName);
        if (await hashHistoriographyText(JSON.stringify(source)) !== preview.sourceHash) {
            throw new Error(t('summaryWorkflow.targetChanged'));
        }
        const copy = await prepareWorldbookCopy(source, preview.target, preview.mode);
        await assertHistoriographyExecutionLease(lease);
        if (copy.floor > getContext().chat.length) throw new Error(t('summaryWorkflow.copyFloorTooHigh'));
        if (Object.keys(draft.entries || {}).length || Object.keys(draft.background?.entries || {}).length) {
            throw new Error(t('summaryWorkflow.copyNeedsEmpty'));
        }
        Object.assign(draft, copy.book);
    }, { createEmptyData: () => ({ entries: {} }) });
    chatCopyPreviews.delete(preview);
    const bookName = scopedWorldbookName(preview.target);
    if (result.committed && bookName) {
        if (!world_names.includes(bookName)) {
            await runHistoriographyPostCommitEffect('刷新世界书列表', () => refreshWorldbookListOnly(preview.target));
        }
        await runHistoriographyPostCommitEffect('刷新复制总结后的世界书', () => reloadEditor(preview.target));
        await runHistoriographyPostCommitEffect('发布世界书更新通知', () => publishHistoriographyUpdate(preview.target));
    }
    return result;
}

export async function exportChatSummaryWorldbook() {
    const target = await getTargetLorebookName();
    if (!isChatLedgerTarget(target) && !isScopedWorldbookTarget(target)) throw new Error(t('summaryWorkflow.chatModeRequired'));
    const lease = await captureHistoriographyExecutionLease({ targetLorebookName: target });
    const snapshot = await createCardSummarySnapshot(await loadWorldInfo(target));
    for (const entry of Object.values(snapshot.entries)) entry.amily2ChatSummaryCopy = true;
    await assertHistoriographyExecutionLease(lease);
    const name = `Amily2-Summary-${Date.now()}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    await mutateBookStrict(name, async (draft, source) => {
        await assertHistoriographyExecutionLease(lease);
        if (source && Object.keys(source.entries || {}).length) throw new Error('Worldbook already exists.');
        Object.assign(draft, snapshot);
    }, { createEmptyData: () => ({ entries: {} }) });
    await refreshWorldbookListOnly(name);
    return name;
}

function captureScopedArchiveAuthorization() {
    if (extension_settings[extensionName]?.historiographyStorageMode !== SCOPED_WORLDBOOK_MODE) return null;
    const lease = captureHistoriographyOperationLease({ authState: pluginAuthStatus });
    return () => assertHistoriographyOperationLease(lease, { authState: pluginAuthStatus });
}

export async function archiveCurrentLedger() {
    try {
        const assertAuthorization = captureScopedArchiveAuthorization();
        const scope = captureChatScope(getContext());
        const targetLorebookName = await getTargetLorebookName();
        if (!targetLorebookName) {
            toastr.error(t('summaryWorkflow.archiveNoTarget'), t('summaryWorkflow.requestUnclear'));
            return false;
        }
        const inspected = await inspectTargetHistoriography(
            targetLorebookName,
        );
        if (inspected?.exists
            && inspected.protocol === HISTORIOGRAPHY_PROTOCOL_SEGMENTED) {
            toastr.warning(
                t('summaryWorkflow.archiveSegmentedBlocked'),
                t('summaryWorkflow.segmentedTitle'),
                { timeOut: 12000 },
            );
            return false;
        }

        const bookData = await loadWorldInfo(targetLorebookName);
        if (!bookData || !bookData.entries) {
            toastr.error(escapeHtml(t('summaryWorkflow.worldbookReadFailed', { worldbook: targetLorebookName })), t('summaryWorkflow.records'));
            return false;
        }

        const ledgerEntryKey = Object.keys(bookData.entries).find(
            (key) => bookData.entries[key].comment === RUNNING_LOG_COMMENT && !bookData.entries[key].disable
        );

        if (!ledgerEntryKey) {
            toastr.info(t('summaryWorkflow.noArchiveNeeded'), t('summaryWorkflow.records'));
            return false;
        }

        assertAuthorization?.();
        const entry = bookData.entries[ledgerEntryKey];
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const newComment = `${RUNNING_LOG_COMMENT}_归档_${timestamp}`;

        entry.comment = newComment;
        entry.disable = true;

        if (isScopedWorldbookTarget(targetLorebookName) && !chatScopesMatch(scope, captureChatScope(getContext()))) {
            throw new Error(t('summaryWorkflow.previewTargetChanged'));
        }
        await loreSaveBook(targetLorebookName, bookData);
        reloadEditor(targetLorebookName);
        toastr.success(escapeHtml(t('summaryWorkflow.archived', { name: newComment })), t('summaryWorkflow.archiveSuccess'));
        return true;

    } catch (error) {
        console.error("[大史官] 归档失败:", error);
        toastr.error(escapeHtml(t('summaryWorkflow.archiveFailed', { error: error.message })), t('summaryWorkflow.records'));
        return false;
    }
}

const scopedArchivePreviews = new WeakMap();

export async function getArchivedLedgers() {
    try {
        const scope = captureChatScope(getContext());
        const targetLorebookName = await getTargetLorebookName();
        if (!targetLorebookName) return [];

        const bookData = await loadWorldInfo(targetLorebookName);
        if (!bookData || !bookData.entries) return [];
        const scoped = isScopedWorldbookTarget(targetLorebookName);
        if (scoped && !chatScopesMatch(scope, captureChatScope(getContext()))) return [];

        const archivedLedgers = Object.entries(bookData.entries)
            .filter(([, entry]) => entry.comment && entry.comment.startsWith(`${RUNNING_LOG_COMMENT}_归档_`))
            .map(([key, entry]) => ({
                key: key,
                comment: entry.comment
            }))
            .sort((a, b) => b.comment.localeCompare(a.comment)); // 按时间倒序排列

        if (scoped) {
            const preview = { scope, target: targetLorebookName, image: JSON.stringify(bookData) };
            for (const archive of archivedLedgers) scopedArchivePreviews.set(Object.freeze(archive), preview);
        }
        return archivedLedgers;

    } catch (error) {
        console.error("[大史官] 获取归档列表失败:", error);
        return [];
    }
}

export async function restoreArchivedLedger(archive) {
    try {
        const assertAuthorization = captureScopedArchiveAuthorization();
        const targetLoreKey = typeof archive === 'string' ? archive : archive?.key;
        const preview = scopedArchivePreviews.get(archive);
        const targetLorebookName = await getTargetLorebookName();
        if (!targetLorebookName) {
            toastr.error(t('summaryWorkflow.restoreNoTarget'), t('summaryWorkflow.requestUnclear'));
            return false;
        }
        const assertPreview = () => {
            if (!preview && !isScopedWorldbookTarget(targetLorebookName)) return;
            if (preview?.target !== targetLorebookName || !chatScopesMatch(preview.scope, captureChatScope(getContext()))) {
                throw new Error(t('summaryWorkflow.previewTargetChanged'));
            }
        };
        assertPreview();
        const inspected = await inspectTargetHistoriography(
            targetLorebookName,
        );
        if (inspected?.exists
            && inspected.protocol === HISTORIOGRAPHY_PROTOCOL_SEGMENTED) {
            toastr.error(
                t('summaryWorkflow.restoreSegmentedBlocked'),
                t('summaryWorkflow.twoActiveBlocked'),
                { timeOut: 12000 },
            );
            return false;
        }

        const bookData = await loadWorldInfo(targetLorebookName);
        if (!bookData || !bookData.entries) {
            toastr.error(escapeHtml(t('summaryWorkflow.worldbookReadFailed', { worldbook: targetLorebookName })), t('summaryWorkflow.records'));
            return false;
        }

        assertPreview();
        assertAuthorization?.();
        if (preview && preview.image !== JSON.stringify(bookData)) {
            throw new Error(t('summaryWorkflow.previewTargetChanged'));
        }
        const targetEntry = bookData.entries[targetLoreKey];
        if (!targetEntry?.comment?.startsWith(`${RUNNING_LOG_COMMENT}_归档_`)) {
            toastr.error(t('summaryWorkflow.archiveMissing'), t('summaryWorkflow.invalidRequest'));
            return false;
        }

        const currentActiveKey = Object.keys(bookData.entries).find(
            (key) => bookData.entries[key].comment === RUNNING_LOG_COMMENT && !bookData.entries[key].disable
        );

        if (currentActiveKey) {
            if (currentActiveKey !== targetLoreKey) {
                const activeEntry = bookData.entries[currentActiveKey];
                const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
                activeEntry.comment = `${RUNNING_LOG_COMMENT}_归档_${timestamp}`;
                activeEntry.disable = true;
                toastr.info(escapeHtml(t('summaryWorkflow.autoArchived', { name: activeEntry.comment })), t('summaryWorkflow.autoArchive'));
            }
        }
        targetEntry.comment = RUNNING_LOG_COMMENT;
        targetEntry.disable = false;

        await loreSaveBook(targetLorebookName, bookData);
        reloadEditor(targetLorebookName);
        toastr.success(t('summaryWorkflow.restored'), t('summaryWorkflow.restoreSuccess'));
        return true;

    } catch (error) {
        console.error("[大史官] 回溯失败:", error);
        toastr.error(escapeHtml(t('summaryWorkflow.restoreFailed', { error: error.message })), t('summaryWorkflow.records'));
        return false;
    }
}
