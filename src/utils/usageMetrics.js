const aggregateMetrics = (usageLogs = [], startedAt = Date.now()) => {
  const modelsSet = new Set();
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;

  for (const log of usageLogs) {
    if (!log) continue;
    if (log.modelUsed) {
      modelsSet.add(log.modelUsed);
    }
    const usage = log.usage || {};
    promptTokens += Number(usage.prompt_tokens) || 0;
    completionTokens += Number(usage.completion_tokens) || 0;
    totalTokens += Number(usage.total_tokens) || 0;
  }

  return {
    modelsUsed: Array.from(modelsSet),
    totalDurationMs: Math.max(0, Date.now() - startedAt),
    promptTokens,
    completionTokens,
    totalTokens,
  };
};

const buildInitialNodeProgress = (nodes = []) => {
  const now = new Date();
  return nodes.map(({ node, label }) => ({
    node,
    label,
    status: "pending",
    modelUsed: "",
    durationMs: 0,
    updatedAt: now,
  }));
};

const runTrackedNode = async (state, node, label, executor) => {
  const startedAt = Date.now();
  await state.onProgress?.({
    event: "node_started",
    node,
    label,
    status: "running",
  });

  try {
    const outcome = await executor();
    const durationMs = Date.now() - startedAt;
    await state.onProgress?.({
      event: "node_completed",
      node,
      label,
      status: "done",
      modelUsed: outcome.modelUsed || "",
      durationMs,
    });
    return {
      ...outcome,
      durationMs,
      usageLog: {
        modelUsed: outcome.modelUsed || "",
        usage: outcome.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      },
    };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    await state.onProgress?.({
      event: "node_error",
      node,
      label,
      status: "error",
      durationMs,
    });
    throw error;
  }
};

export { aggregateMetrics, buildInitialNodeProgress, runTrackedNode };
