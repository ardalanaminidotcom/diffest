<script lang="ts">
import { formatSizeChange } from "./file-details.js";

const { delta }: { delta: number; } = $props();
</script>

<span class={["size-change font-mono whitespace-nowrap tabular-nums", delta < 0 && "text-added-ink", delta > 0 && "text-removed-ink", delta === 0 && "text-muted"]}
  title={"Net file size change: " + formatSizeChange(delta, true)}>{formatSizeChange(delta)}</span>
