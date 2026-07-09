#ifndef FASTPAY_POLICY_H
#define FASTPAY_POLICY_H

#include <stdint.h>

#define ERR_INVALID_INSTRUCTION_DATA_SIZE 201
#define ERR_INVALID_INSTRUCTION_TYPE      202
#define ERR_INVALID_AGENT_ID              203
#define ERR_POLICY_LIMIT_EXCEEDED         204

typedef enum {
  INSTRUCTION_VERIFY_POLICY = 1
} fastpay_policy_instruction_t;

typedef struct __attribute__((packed)) {
  uint32_t instruction_type;
  uint8_t agent_id[32];
  uint64_t max_spend;
} verify_policy_args_t;

#endif
