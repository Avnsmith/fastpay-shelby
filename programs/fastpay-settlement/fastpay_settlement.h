#ifndef FASTPAY_SETTLEMENT_H
#define FASTPAY_SETTLEMENT_H

#include <stdint.h>

#define ERR_INVALID_INSTRUCTION_DATA_SIZE 101
#define ERR_INVALID_INSTRUCTION_TYPE      102
#define ERR_INVALID_ACCOUNT_INDEX         103
#define ERR_ACCOUNT_SET_WRITABLE_FAILED   104
#define ERR_ACCOUNT_RESIZE_FAILED         105
#define ERR_ACCOUNT_DATA_ACCESS_FAILED    106
#define ERR_SIGNATURE_VERIFICATION_FAILED 107

typedef enum {
  INSTRUCTION_SETTLE_PAYMENT = 1
} fastpay_settlement_instruction_t;

typedef struct __attribute__((packed)) {
  uint32_t instruction_type;
  uint8_t nonce[32];
  uint8_t receiver[32];
  uint64_t amount;
  uint8_t signature[64];
} settle_payment_args_t;

#endif
