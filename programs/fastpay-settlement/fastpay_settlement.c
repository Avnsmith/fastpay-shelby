#include <tn_sdk.h>
#include "fastpay_settlement.h"

TSDK_ENTRYPOINT_FN void start(void) {
  tsdk_txn_t const *txn = tsdk_get_txn();
  uchar const *instr_data = tsdk_txn_get_instr_data(txn);
  ulong instr_sz = tsdk_txn_get_instr_data_sz(txn);

  // 1. Check minimum size for instruction type
  if (instr_sz < sizeof(uint32_t)) {
    tsdk_revert(ERR_INVALID_INSTRUCTION_DATA_SIZE);
  }

  uint32_t const *instr_type = (uint32_t const *)instr_data;

  // 2. Handle instructions
  if (*instr_type == INSTRUCTION_SETTLE_PAYMENT) {
    // Check exact struct size
    if (instr_sz != sizeof(settle_payment_args_t)) {
      tsdk_revert(ERR_INVALID_INSTRUCTION_DATA_SIZE);
    }

    settle_payment_args_t const *args = (settle_payment_args_t const *)instr_data;

    // Validate receiver address is not empty
    int all_zeros = 1;
    for (int i = 0; i < 32; i++) {
      if (args->receiver[i] != 0) {
        all_zeros = 0;
        break;
      }
    }
    if (all_zeros) {
      tsdk_revert(ERR_INVALID_ACCOUNT_INDEX);
    }

    tsdk_return(TSDK_SUCCESS);
  } else {
    tsdk_revert(ERR_INVALID_INSTRUCTION_TYPE);
  }
}
