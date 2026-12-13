const FILE_FIELDS = {
    "BOARD.md": "boardSource",
    "KANBAN-CONFIG.md": "configSource",
    "KANBAN-HISTORY.md": "historySource",
};

function currentBundle(state) {
    return Object.fromEntries(
        Object.values(FILE_FIELDS).map((field) => [field, state[field]]),
    );
}

function assertRequestId(requestId) {
    if (typeof requestId !== "string" || !requestId) {
        throw new Error("The preview save has no request ID.");
    }
    return requestId;
}

export function stagePreviewSave(model, entry, { requestId, request }, eventTimestamp = new Date().toISOString()) {
    assertRequestId(requestId);
    if (entry.cancelledSaveRequests?.has(requestId)) {
        throw new Error("The preview save request was cancelled.");
    }
    if (!request?.base) {
        throw new Error("The preview received an empty save request.");
    }
    const current = currentBundle(entry.state);
    const plan = model.planBundleSave({
        ...request,
        recovery: undefined,
        current,
        at: eventTimestamp,
    });
    const review = {
        operationId: `preview-save-${++entry.nextSaveOperation}`,
        requestId,
        base: request.base,
        current,
        next: plan.bundle,
        events: plan.events,
        changedFiles: plan.changedFiles,
        eventTimestamp,
    };
    entry.stagedSave = review;
    return review;
}

export function confirmPreviewSave(model, entry, { requestId, operationId }) {
    assertRequestId(requestId);
    if (entry.cancelledSaveRequests?.has(requestId)) {
        throw new Error("The preview save request was cancelled.");
    }
    const review = entry.stagedSave;
    if (!review || review.operationId !== operationId) {
        throw new Error("The reviewed preview save is no longer available. Review it again.");
    }
    const current = currentBundle(entry.state);
    for (const field of Object.values(FILE_FIELDS)) {
        if (current[field] !== review.current[field]) {
            throw new Error("The preview bundle changed after the save was reviewed. Reload before saving.");
        }
    }
    model.validateBundleSources(
        review.next.boardSource,
        review.next.configSource,
        review.next.historySource,
    );
    Object.assign(entry.state, review.next);
    entry.stagedSave = null;
    return { ...entry.state, events: review.events };
}

export function cancelPreviewSave(entry, { requestId }) {
    assertRequestId(requestId);
    entry.cancelledSaveRequests ??= new Set();
    entry.cancelledSaveRequests.add(requestId);
    if (entry.stagedSave?.requestId === requestId
        || entry.activeConfirmedSaveRequestId === requestId) {
        entry.stagedSave = null;
    }
    return { cancelled: true };
}
