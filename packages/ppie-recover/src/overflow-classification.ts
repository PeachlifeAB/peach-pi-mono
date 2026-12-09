import { classifyError, TRANSIENT_RE } from "./error-classifier.ts";
import { coreHandlesOverflow } from "./overflow-detection.ts";
import type { EmergencyPruner, OverflowRecoveryState, UnclassifiedErrorRecord } from "./overflow-recovery-types.ts";
import { normalizeErrorSignature } from "./retry-utils.ts";

export function createOverflowClassification(options: { state: OverflowRecoveryState; pruner: EmergencyPruner }) {
	const { state, pruner } = options;
	const classifyAndTrack = (errorMessage: string) => {
		const errorClass = classifyError(errorMessage);
		const signature = normalizeErrorSignature(errorMessage);
		state.activeErrorSignature = signature;
		state.activeErrorClass = errorClass;
		state.activeErrorMessage = errorMessage;
		if (errorClass === "context_overflow") {
			// A provider overflow rejection is a reduction demand. Arm the
			// emergency-prune budget at the one gate every provider error
			// passes through, so the next outgoing payload is trimmed to fit
			// the window. The context-overflow path's other lever is
			// compaction; when pi cannot compact (one message larger than the
			// keep-recent budget yields "Nothing to compact") the untrimmed
			// retry replays the identical 400 until the retry budget dies.
			pruner.rememberOverflow(errorMessage, state.lastOutgoingPayloadChars);
		}
		if (errorClass === "transient" && !TRANSIENT_RE.test(errorMessage)) {
			const existing = state.unclassifiedErrors.get(signature);
			state.unclassifiedErrors.set(signature, {
				errorClass,
				signature,
				count: (existing?.count ?? 0) + 1,
			});
		}
		return { errorClass, signature };
	};

	const listUnclassifiedErrors = (): UnclassifiedErrorRecord[] => [...state.unclassifiedErrors.values()];

	const shouldDeferToCore = (errorMessage: string, signature: string): boolean => {
		if (!coreHandlesOverflow(errorMessage)) return false;
		if (state.deferredCoreOverflowSignature === signature) return false;
		state.deferredCoreOverflowSignature = signature;
		return true;
	};

	return {
		classifyAndTrack,
		listUnclassifiedErrors,
		shouldDeferToCore,
	};
}
