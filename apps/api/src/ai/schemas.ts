// JSON shapes the models must return, shared by every provider.

export const READING_SCHEMA = {
  type: "object",
  properties: {
    text: { type: "string" },
    uncertain: {
      type: "array",
      items: {
        type: "object",
        properties: { text: { type: "string" }, reason: { type: "string" } },
        required: ["text", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["text", "uncertain"],
  additionalProperties: false,
} as const;

export const MOMENTS_SCHEMA = {
  type: "object",
  properties: {
    moments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          first_sentence: { type: "integer" },
          last_sentence: { type: "integer" },
          label: { type: "string" },
        },
        required: ["first_sentence", "last_sentence", "label"],
        additionalProperties: false,
      },
    },
  },
  required: ["moments"],
  additionalProperties: false,
} as const;
