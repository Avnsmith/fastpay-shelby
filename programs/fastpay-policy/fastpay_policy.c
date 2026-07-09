#include <tn_sdk.h>
#include "fastpay_policy.h"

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
  if (*instr_type == INSTRUCTION_VERIFY_POLICY) {
    // Check exact struct size
    if (instr_sz != sizeof(verify_policy_args_t)) {
      tsdk_revert(ERR_INVALID_INSTRUCTION_DATA_SIZE);
    }

    verify_policy_args_t const *args = (verify_policy_args_t const *)instr_data;

    // Validate agent_id is not empty
    int all_zeros = 1;
    for (int i = 0; i < 32; i++) {
      if (args->agent_id[i] != 0) {
        all_zeros = 0;
        break;
      }
    }
    if (all_zeros) {
      tsdk_revert(ERR_INVALID_AGENT_ID);
    }

    // Check policy limits (for demo check max_spend is not zero)
    if (args->max_spend == 0) {
      tsdk_revert(ERR_POLICY_LIMIT_EXCEEDED);
    }

    tsdk_return(TSDK_SUCCESS);
  } else {
    tsdk_revert(ERR_INVALID_INSTRUCTION_TYPE);
  }
}
