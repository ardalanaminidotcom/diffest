<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import github from "@iconify-icons/lucide/github";

const { repository }: { repository?: string; } = $props();
</script>

{#if repository}
  <span role="img" aria-label="GitHub repository" title={repository} class="github-indicator grid shrink-0 place-items-center text-muted">
    <Icon icon={github} class="block size-[15px]" aria-hidden="true" />
  </span>
{/if}
