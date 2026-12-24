import { isLite } from '../utils/edition.js';
import { getContext, extension_settings } from "/scripts/extensions.js";
import { extensionName } from "../utils/settings.js";
import { processMessageUpdate } from './table-system/TableSystemService.js';
import { messagePipeline } from './pipeline/MessagePipeline.js';

export async function onMessageReceived(data) {
    if (!isLite) {
        window.lastPreOptimizationResult = null;
        document.dispatchEvent(new CustomEvent('preOptimizationTextUpdated'));
    }

    const context = getContext();
    if ((data && data.is_user) || context.isWaitingForUserInput) { return; }

    const settings = extension_settings[extensionName];
    const chat = context.chat;
    if (!chat || chat.length === 0) { return; }

    const latestMessage = chat[chat.length - 1];
    if (latestMessage.is_user) { return; }

    await messagePipeline.execute({
        messageId: chat.length - 1,
        latestMessage,
        chat,
        settings,
        optimizationResult: null,
    });
}

// Kept for SWIPED / EDITED event handlers in index.js
export async function handleTableUpdate(messageId) {
    await processMessageUpdate(messageId);
}
