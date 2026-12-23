<script lang="ts">
import desktopPackage from "../../package.json" with { type: "json" };
</script>

<span class="flex items-center gap-[0.45rem] font-bold">
  <img class="size-5 shrink-0" src="/favicon.png" alt="" draggable="false" />
  <span class="wrap-anywhere">
    Diffest <small class="ms-0.5 text-[0.85rem] font-normal text-muted">v{desktopPackage.version}</small>
  </span>
</span>
