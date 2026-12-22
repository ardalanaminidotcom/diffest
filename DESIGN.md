---
name: Diffest
description: Design guidelines for reviewing Git changes and GitHub pull requests in Diffest.
---

## Overview

Keep the review workspace organized around Projects on the left, the review toolbar above the diff, and Files on the right. Settings open in a centered sheet with the same controls and focus treatment as the workspace. The Files sidebar should make the group structure, current file, and review progress legible with a quick scan.

## Colors

The semantic `--ui-*` properties in [app.css](apps/desktop/src/app.css) are the source for both themes. Light mode uses white and slate-tinted gray. Dark mode uses graphite panels with lighter slate group headers. The global Theme setting offers System, Light, and Dark. System follows changes to the device appearance.

Use the accent for focus, active tabs, and review progress. Use a soft selection fill and stronger text for the active project or file. Viewed checkboxes indicate file or group progress independently of selection. A dash marks a partially viewed group. Added and removed counts pair their colors with explicit signs.

Give each pull request state a distinct icon and a matching label in both Overview and Diff. Use green for Open, muted gray for Draft, purple for Merged, and red for Closed.

## Typography

Use the system sans-serif for interface labels and filenames. Reserve monospace for paths when shown as code, revision identifiers, and change counts. Use stronger weight for section headers and filenames, and muted text for secondary metadata.

## Layout

Start with a 234px Projects sidebar and a 300px Files sidebar. Keep both independently resizable. Below 1000px, float Projects over the review. Hovering over a collapsed sidebar button temporarily reveals the panel. Keep the diff in place while the panel floats. A pin restores the docked view when space permits. Respect reduced motion for panel transitions and feedback.

Label the docked sidebar Projects beside its toggle. Keep the app icon, name, and version together as static information in the footer. The update action and Settings gear are separate buttons. In Settings, put the scope picker above the navigation. Show GitHub and About only for Global, with About just above Return to review.

Show the detected project icon or the user’s choice. A click on the icon previews changes in a popover. Keep the pinned drag handle separate. Below 191px, hide the icon to give names and paths room and keep the picker available through the project menu. Only projects with a GitHub repository show the GitHub mark, which opens the repository in a browser. Keep the local path on linked checkouts and show the full repository name for GitHub-only projects.

Center the native macOS window controls in the 44px title bar. When Projects is collapsed or floating, show the selected project’s icon before its name in the toolbar and the GitHub button after it for linked repositories.

Keep the review toolbar on one 54px row. When space is tight, show icons for Unified and Split and shorten the Pull label to the action and count. Keep the full labels accessible. Use the same Files heading and grouped line totals in the PR overview and sidebar.

Keep the review modes in one row and highlight the selected mode with the selection fill. In Range, place the down arrow between the Target and Source labels so both branch pickers get the full remaining width. Clicking it swaps the branches. Center the file icon, grouped change counts, Git status and checkbox on the same line in both file layouts.

Use a 44px diff header. Below 600px of available diff width, put image controls above their preview. Tighten the header gaps below 460px and use labeled icons when preview controls or badges compete with staging actions. Below 350px, move counts and actions to a second row and use a 76px header. Keep the virtualized viewer’s header measurements in sync with those heights.

Use a readable category band, an indented subcategory with a nesting guide, and distinct file rows. For categories, subcategories, and folders, center the matching file count in the Git status column (A, M, D). Keep counts visible when groups collapse. Keep added and removed line totals to the left of that column and review checkboxes to the right. The default hierarchy compacts single-child filesystem folder chains and keeps the current category, subcategory, and folder visible while scrolling their files. Use Pierre’s Complete file icons with matching colors in the list and diff headers. Use Diffest’s review colors for Git status badges. In the flat layout, show nested file directories without the trailing slash. Keep a root file on one line when space permits. Move its staging status below the name when the label area gets narrow. Folder, subcategory, and category checkboxes apply to matching files in the group, including files in collapsed folders. Search and the unreviewed filter narrow the tree. The stream and progress totals always cover the full review. The row tooltip exposes the full path and any previous name.

## Shapes

Standard controls use a 32px minimum height and 7px corner radius. The segmented control uses that height for the whole group. Use square icon buttons for toolbar actions and give every icon-only control an accessible name.

## Components

- Use [Button](apps/desktop/src/lib/ui/button.svelte) for actions, navigation rows, tabs, and icon buttons. Choose the variant that matches the control's role.
- Use [Picker](apps/desktop/src/lib/ui/picker.svelte) for single selection. It styles the trigger, grouped options, and selected state using theme tokens. Worktree options include a branch and path. Menus support arrow keys, Home, End, type-ahead, Escape, and Tab.
- Use [DiffLayoutControl](apps/desktop/src/lib/ui/diff-layout-control.svelte) for the Unified/Split choice in the toolbar and settings.
- Use `.ui-input` and `.ui-checkbox` for form controls. Preserve native form semantics such as value validation, labels, and keyboard activation.
