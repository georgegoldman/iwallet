// utils/router_schema.ts
export const SimplePlannerSchema = {
  name: "plan_tasks",
  description: "Break user intent into sequential DeFi tasks",
  parameters: {
    type: "object",
    properties: {
      tasks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            task_description: {
              type: "string",
              description: "Human readable description of this step",
            },
            extracted_data: {
              type: "object",
              description: "All parameters needed to execute this task",
              properties: {
                // amounts
                amount: { type: "number" },
                coinSymbol: { type: "string" },
                coinType: { type: "string" },
                recipient: { type: "string" },
                // deepbook
                poolKey: { type: "string" },
                isBid: { type: "boolean" },
                quantity: { type: "number" },
                price: { type: "number" },
                expiration: { type: "number" },
                orderType: { type: "string" },
                selfMatchingOption: { type: "string" },
                payWithDeep: { type: "boolean" },
                clientOrderId: { type: "number" },
                // manager
                managerKey: { type: "string" },
                coinKey: { type: "string" },
              },
            },
          },
          required: ["task_description", "extracted_data"],
        },
      },
    },
    required: ["tasks"],
  },
};
