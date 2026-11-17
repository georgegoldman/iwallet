module 0x0::agent_policy;

/// Represents a cryptographic spending limit for an autonomous agent
public struct AgentPolicy has key, store {
    id: UID,
    agent_pub_key: vector<u8>,
    max_sui_exposure: u64,
    current_exposure: u64,
}

const EExceedsRiskLimit: u64 = 0;

/// Creates a new policy (Agent Pass) capping the bot's risk
public fun create_risk_policy(
    agent_key: vector<u8>,
    max_exposure: u64,
    ctx: &mut TxContext
): AgentPolicy {
    AgentPolicy {
        id: object::new(ctx),
        agent_pub_key: agent_key,
        max_sui_exposure: max_exposure,
        current_exposure: 0,
    }
}

/// Validates that the agent is not over-leveraging the treasury
public fun validate_agent_trade(
    policy: &mut AgentPolicy,
    trade_amount: u64
) {
    assert!(
        policy.current_exposure + trade_amount <= policy.max_sui_exposure,
        EExceedsRiskLimit
    );
    policy.current_exposure = policy.current_exposure + trade_amount;
}
