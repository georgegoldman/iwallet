module memcoin_protocol::agent_policy;

use sui::event;

/// Represents a cryptographic spending limit for an autonomous agent
public struct AgentPolicy has key, store {
    id: UID,
    agent_pub_key: vector<u8>,
    max_sui_exposure: u64,
    current_exposure: u64,
}

public struct RiskPolicyCreatedEvent has copy, drop {
    policy_id: address,
    agent_pub_key: vector<u8>,
    max_sui_exposure: u64,
}

public struct AgentTradeValidatedEvent has copy, drop {
    policy_id: address,
    trade_amount: u64,
    current_exposure: u64,
    max_sui_exposure: u64,
}

const EExceedsRiskLimit: u64 = 0;
const EZeroTradeAmount: u64 = 1;

/// Creates a new policy (Agent Pass) capping the bot's risk
public fun create_risk_policy(
    agent_key: vector<u8>,
    max_exposure: u64,
    ctx: &mut TxContext
): AgentPolicy {
    let id = object::new(ctx);
    let policy_id = id.uid_to_address();
    event::emit(RiskPolicyCreatedEvent {
        policy_id,
        agent_pub_key: agent_key,
        max_sui_exposure: max_exposure,
    });
    AgentPolicy {
        id,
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
    assert!(trade_amount > 0, EZeroTradeAmount);
    assert!(
        (policy.current_exposure as u128) + (trade_amount as u128) <= (policy.max_sui_exposure as u128),
        EExceedsRiskLimit
    );
    policy.current_exposure = policy.current_exposure + trade_amount;
    event::emit(AgentTradeValidatedEvent {
        policy_id: policy.id.uid_to_address(),
        trade_amount,
        current_exposure: policy.current_exposure,
        max_sui_exposure: policy.max_sui_exposure,
    });
}
