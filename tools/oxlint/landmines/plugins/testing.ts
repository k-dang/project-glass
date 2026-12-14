import { definePlugin } from "@oxlint/plugins";

import { noFlakeMasking } from "../rules/no-flake-masking.ts";
import { noRealWaits } from "../rules/no-real-waits.ts";
import { noUnboundedWaits } from "../rules/no-unbounded-waits.ts";

const plugin = definePlugin({
  meta: { name: "landmines-testing" },
  rules: {
    "no-flake-masking": noFlakeMasking,
    "no-real-waits": noRealWaits,
    "no-unbounded-waits": noUnboundedWaits,
  },
});

// oxlint-disable-next-line import/no-default-export
export default plugin;
