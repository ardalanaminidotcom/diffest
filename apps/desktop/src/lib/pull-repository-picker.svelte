<script lang="ts">
import type { GitHubRemote } from "./revisions.js";
import Picker from "./ui/picker.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  repositories: GitHubRemote[];
  selected?: string;
  disabled: boolean;
  onselect(value: string): void;
}
/* eslint-enable @stylistic/key-spacing */

const { repositories, selected, disabled, onselect }: Properties = $props();
const choices = $derived(repositories.map(remote => ({
  value: remote.fullName.toLowerCase(),
  label: remote.fullName,
  hint : remote.name,
})));
</script>

<Picker id="pull-repository-picker" label="Pull request repository" value={selected?.toLowerCase() ?? ""}
  placeholder="Select a repository" groups={[{ choices }]} {disabled} {onselect} />
