module Ai
  # JSON shapes the models must return, shared by every provider.
  module Schemas
    READING = {
      type: "object",
      properties: {
        text: { type: "string" },
        uncertain: {
          type: "array",
          items: {
            type: "object",
            properties: { text: { type: "string" }, reason: { type: "string" } },
            required: %w[text reason],
            additionalProperties: false
          }
        }
      },
      required: %w[text uncertain],
      additionalProperties: false
    }.freeze

    MOMENTS = {
      type: "object",
      properties: {
        moments: {
          type: "array",
          items: {
            type: "object",
            properties: {
              first_sentence: { type: "integer" },
              last_sentence: { type: "integer" },
              label: { type: "string" }
            },
            required: %w[first_sentence last_sentence label],
            additionalProperties: false
          }
        }
      },
      required: %w[moments],
      additionalProperties: false
    }.freeze
  end
end
