import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { OverflowRecoveryState } from "./overflow-recovery-types.ts";
import type { RecoveryBudgetDecision } from "./recovery-budget.ts";

export function createFallbackCompactionBudget(
	state: OverflowRecoveryState,
	maxAttempts: (ctx: ExtensionContext | undefined) => number,
) {
	const peek = (ctx: ExtensionContext | undefined) => ({
		attempt: state.contextFallbackCompactionAttempts + 1,
		limit: maxAttempts(ctx),
	});
	const consume = (ctx: ExtensionContext | undefined): RecoveryBudgetDecision => {
		const decision = peek(ctx);
		const allowed = decision.attempt <= decision.limit;
		if (allowed) state.contextFallbackCompactionAttempts = decision.attempt;
		return { ...decision, allowed };
	};
	return { peek, consume };
}
