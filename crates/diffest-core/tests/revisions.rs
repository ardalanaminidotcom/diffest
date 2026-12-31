use base64::{Engine as _, engine::general_purpose::STANDARD};
use diffest_core::{
    Application, ComparisonMode, FileDetailsSource, FileRead, IconFile, PatchSide, ProjectIcon,
    ProjectVisibility, PullRead,
};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

fn git(directory: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(directory)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim_end().into()
}

fn init_project(directory: &Path) -> PathBuf {
    let main = directory.join("project");
    fs::create_dir(&main).unwrap();
    git(&main, &["init", "-b", "main"]);
    configure_user(&main);
    main.canonicalize().unwrap()
}

fn register_pull_checkout(directory: &Path, checkout: &Path, remote: &str) -> Application {
    git(
        checkout,
        &[
            "remote",
            "add",
            remote,
            "https://github.com/acme/widgets.git",
        ],
    );
    let app = Application::new(directory.join("diffest.sqlite3"));
    app.register_project(checkout).unwrap();
    app
}

#[test]
fn pull_comparison_uses_the_reviewed_baseline_and_original_renamed_blobs() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    let original = "const prefix = 1;\nconst value = 'old';\nconst suffix = 2;\n";
    let edited = original.replace("old", "new");
    fs::write(checkout.join("old.ts"), original).unwrap();
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "Shared baseline"]);
    let baseline = git(&checkout, &["rev-parse", "HEAD"]);
    git(&checkout, &["switch", "-c", "topic"]);
    git(&checkout, &["mv", "old.ts", "new.ts"]);
    fs::write(checkout.join("new.ts"), &edited).unwrap();
    git(&checkout, &["commit", "-am", "Rename and edit"]);
    let head = git(&checkout, &["rev-parse", "HEAD"]);
    git(&checkout, &["switch", "main"]);
    git(&checkout, &["merge", "--ff-only", "topic"]);
    fs::write(checkout.join("new.ts"), "base moved past the change\n").unwrap();
    git(&checkout, &["commit", "-am", "Move base"]);
    let base = git(&checkout, &["rev-parse", "HEAD"]);
    git(&checkout, &["replace", &head, &base]);
    fs::write(checkout.join("new.ts"), "unfinished edits\n").unwrap();
    let app = register_pull_checkout(temp.path(), &checkout, "origin");
    let comparison = app
        .prepare_pull_comparison(
            &checkout,
            "acme/widgets",
            [&base, &head],
            Some(&baseline),
            PullRead::Open {
                fetch: Some(42),
                commits: 1,
            },
        )
        .unwrap();
    let files = comparison.files().unwrap();
    assert_eq!(files.len(), 1);
    let file = &files[0];
    assert_eq!(file.status, 'R');
    assert_eq!(file.previous_path.as_deref(), Some("old.ts"));
    assert_eq!(file.path, "new.ts");
    assert!(file.patch.contains("+const value = 'new';"));
    let versions = comparison
        .file_versions(
            &file.path,
            file.previous_path.as_deref(),
            file.status,
            FileRead::DiffText,
        )
        .unwrap();
    let before = versions.before.unwrap();
    let after = versions.after.unwrap();
    assert_eq!(before.path, "old.ts");
    assert_eq!(before.text.as_deref(), Some(original));
    assert_eq!(after.path, "new.ts");
    assert_eq!(after.text, Some(edited));
    assert_eq!(git(&checkout, &["branch", "--show-current"]), "main");
    assert_eq!(
        fs::read_to_string(checkout.join("new.ts")).unwrap(),
        "unfinished edits\n"
    );
}

#[test]
fn pull_file_fallback_reads_the_pinned_comparison_without_switching_branches() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    let path = checkout.join("notes.txt");
    fs::write(&path, "merge base\n").unwrap();
    git(&checkout, &["add", "notes.txt"]);
    git(&checkout, &["commit", "-m", "Common ancestor"]);
    let ancestor = git(&checkout, &["rev-parse", "HEAD"]);
    git(&checkout, &["switch", "-c", "topic"]);
    fs::write(&path, "pinned head\n").unwrap();
    git(&checkout, &["commit", "-am", "Pull request head"]);
    let head = git(&checkout, &["rev-parse", "HEAD"]);
    fs::write(&path, "advanced head\n").unwrap();
    git(
        &checkout,
        &["commit", "-am", "Advance topic after opening the PR"],
    );
    git(&checkout, &["switch", "main"]);
    fs::write(&path, "base branch tip\n").unwrap();
    git(&checkout, &["commit", "-am", "Diverge from topic"]);
    let base = git(&checkout, &["rev-parse", "HEAD"]);
    fs::write(&path, "working edits\n").unwrap();
    let app = register_pull_checkout(temp.path(), &checkout, "upstream");
    assert!(
        app.prepare_pull_comparison(
            &checkout,
            "acme/widgets",
            [&base, &head],
            None,
            PullRead::Open {
                fetch: Some(42),
                commits: 2
            }
        )
        .is_err()
    );
    let comparison = app
        .prepare_pull_comparison(
            &checkout,
            "acme/widgets",
            [&base, &head],
            None,
            PullRead::Open {
                fetch: Some(42),
                commits: 1,
            },
        )
        .unwrap();
    assert_eq!(comparison.start(), ancestor);
    let files = comparison.files().unwrap();
    assert!(files[0].patch.contains("-merge base\n+pinned head"));
    let missing = "0000000000000000000000000000000000000001";
    assert!(
        app.prepare_pull_comparison(
            &checkout,
            "acme/widgets",
            [missing, &head],
            None,
            PullRead::File { status: 'A' }
        )
        .is_ok()
    );
    assert_eq!(
        app.prepare_pull_comparison(
            &checkout,
            "acme/widgets",
            [&base, missing],
            Some(&ancestor),
            PullRead::File { status: 'D' }
        )
        .unwrap()
        .start(),
        ancestor
    );
    let details = comparison
        .file_versions("notes.txt", None, 'M', FileRead::DiffText)
        .unwrap();
    assert_eq!(
        details.before.unwrap().text.as_deref(),
        Some("merge base\n")
    );
    assert_eq!(
        details.after.unwrap().text.as_deref(),
        Some("pinned head\n")
    );
    assert_eq!(git(&checkout, &["branch", "--show-current"]), "main");
    assert_eq!(fs::read_to_string(path).unwrap(), "working edits\n");
}

#[test]
fn review_sessions_and_the_last_opened_project_survive_a_database_reopen() {
    let temp = tempfile::tempdir().unwrap();
    let first = tempfile::tempdir_in(temp.path()).unwrap();
    let second = tempfile::tempdir_in(temp.path()).unwrap();
    let first_checkout = init_project(first.path());
    let second_checkout = init_project(second.path());
    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());
    let first_id = app.register_project(&first_checkout).unwrap().project.id;
    let second_id = app.register_project(&second_checkout).unwrap().project.id;
    let first_review = serde_json::json!({
        "checkout": first_checkout,
        "tab": "range",
        "commit": "",
        "range": { "base": "HEAD", "target": "refs/remotes/origin/main", "mode": "divergence" },
        "layout": "split",
        "file": "src/main.rs",
        "offset": 27.5,
        "collapsed": false,
    });
    let second_review = serde_json::json!({
        "checkout": second_checkout,
        "tab": "commit",
        "commit": "earlier",
        "range": { "base": "", "target": "HEAD", "mode": "between" },
        "layout": null,
        "file": null,
        "offset": 0.0,
        "collapsed": null,
    });

    let initial = app.read_review_sessions().unwrap();
    assert_eq!(initial.last_project_id, None);
    assert!(initial.sessions.is_empty());
    app.remember_review_project(first_id).unwrap();
    app.remember_review_project(second_id).unwrap();
    app.save_review_session(
        second_id,
        &serde_json::from_value(second_review.clone()).unwrap(),
    )
    .unwrap();
    app.save_review_session(
        first_id,
        &serde_json::from_value(first_review.clone()).unwrap(),
    )
    .unwrap();
    drop(app);

    let app = Application::new(database);
    let restored = app.read_review_sessions().unwrap();
    assert_eq!(restored.last_project_id, Some(second_id));
    assert_eq!(
        serde_json::to_value(&restored.sessions[&first_id]).unwrap(),
        first_review
    );
    assert_eq!(
        serde_json::to_value(&restored.sessions[&second_id]).unwrap(),
        second_review
    );

    app.remember_review_project(first_id).unwrap();
    let restored = app.read_review_sessions().unwrap();
    assert_eq!(restored.last_project_id, Some(first_id));
    assert_eq!(
        serde_json::to_value(&restored.sessions[&first_id]).unwrap(),
        first_review
    );
}

fn worktree_source(patch: &diffest_core::WorktreePatch) -> FileDetailsSource {
    FileDetailsSource::Worktree {
        fingerprint: patch.fingerprint.clone(),
        path: patch.file.path.clone(),
        previous_path: patch.file.previous_path.clone(),
        path_bytes: patch.file.path_bytes.clone(),
        previous_path_bytes: patch.file.previous_path_bytes.clone(),
    }
}

#[test]
fn file_details_use_the_index_between_the_committed_and_working_versions() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    let path = main.join("notes.txt");
    fs::write(main.join(".gitattributes"), "notes.txt text eol=crlf\n").unwrap();
    fs::write(&path, "committed\n").unwrap();
    git(&main, &["add", ".gitattributes", "notes.txt"]);
    git(&main, &["commit", "-m", "Initial version"]);
    fs::write(&path, "index\n").unwrap();
    git(&main, &["add", "notes.txt"]);
    fs::write(&path, "working tree\r\n").unwrap();

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    let patches = app.open_worktree_review(&main).unwrap();
    let sizes = |side| {
        let patch = patches.iter().find(|patch| patch.side == side).unwrap();
        let details = app
            .file_details(&main, worktree_source(patch))
            .unwrap();
        (
            details.before.unwrap().byte_size,
            details.after.unwrap().byte_size,
        )
    };
    assert_eq!(sizes(PatchSide::Staged), (Some(10), Some(6)));
    assert_eq!(sizes(PatchSide::Unstaged), (Some(6), Some(14)));

    let text = |side| {
        let patch = patches.iter().find(|patch| patch.side == side).unwrap();
        let details = app
            .file_details_with_text(&main, worktree_source(patch))
            .unwrap();
        (details.before.unwrap().text, details.after.unwrap().text)
    };
    assert_eq!(
        text(PatchSide::Staged),
        (Some("committed\n".into()), Some("index\n".into()))
    );
    assert_eq!(
        text(PatchSide::Unstaged),
        (Some("index\n".into()), Some("working tree\n".into()))
    );

    let reviewed = patches
        .iter()
        .find(|patch| patch.side == PatchSide::Unstaged)
        .unwrap();
    fs::write(&path, "changed after opening\n").unwrap();
    assert!(
        app.file_details(&main, worktree_source(reviewed))
        .is_err()
    );
}

const GIF: &str = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=";

#[test]
fn added_and_deleted_images_show_their_present_side_and_corrupt_images_keep_metadata() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    let gif = STANDARD.decode(GIF).unwrap();
    let png = STANDARD.decode(PNG).unwrap();
    fs::write(main.join("deleted.gif"), &gif).unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Original image"]);
    fs::remove_file(main.join("deleted.gif")).unwrap();
    fs::write(main.join("added.png"), &png).unwrap();
    fs::write(main.join("broken.png"), "invalid image").unwrap();

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    let patches = app.open_worktree_review(&main).unwrap();
    assert_eq!(patches.len(), 3);
    for patch in patches {
        let details = app
            .file_details(&main, worktree_source(&patch))
            .unwrap();
        let metadata = app
            .file_details_with_preview(&main, worktree_source(&patch), false)
            .unwrap();
        for (full, metadata) in [(&details.before, metadata.before), (&details.after, metadata.after)] {
            assert_eq!(
                full.as_ref().map(|version| version.byte_size),
                metadata.as_ref().map(|version| version.byte_size),
            );
            assert!(metadata.is_none_or(|version| version.preview.is_none()));
        }
        match patch.file.path.as_str() {
            "deleted.gif" => {
                assert!(details.after.is_none());
                let before = details.before.unwrap();
                assert_eq!(before.byte_size, Some(gif.len() as u64));
                assert_eq!(before.format, Some("GIF"));
                assert_eq!(before.preview, Some(format!("data:image/gif;base64,{GIF}")));
            }
            "added.png" => {
                assert!(details.before.is_none());
                let after = details.after.unwrap();
                assert_eq!(after.byte_size, Some(png.len() as u64));
                assert_eq!(after.format, Some("PNG"));
                assert_eq!(after.preview, Some(format!("data:image/png;base64,{PNG}")));
            }
            "broken.png" => {
                assert!(details.before.is_none());
                let after = details.after.unwrap();
                assert_eq!(after.byte_size, Some(13));
                assert_eq!(after.format, Some("PNG"));
                assert!(after.preview.is_none());
            }
            path => panic!("Unexpected patch for {path}"),
        }
    }
}

#[test]
fn git_paired_rename_compares_both_paths_and_detects_their_actual_formats() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::create_dir(main.join("images")).unwrap();
    // Shared trailing bytes allow Git to pair the files while their image headers differ.
    let padding = b"retained image metadata\n".repeat(64);
    let gif = [STANDARD.decode(GIF).unwrap(), padding.clone()].concat();
    let png = [STANDARD.decode(PNG).unwrap(), padding].concat();
    fs::write(main.join("images/source.gif"), &gif).unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Original format"]);
    fs::remove_file(main.join("images/source.gif")).unwrap();
    fs::write(main.join("images/destination.png"), &png).unwrap();
    git(&main, &["add", "-A"]);
    git(&main, &["commit", "-m", "Rename and convert"]);

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    let comparison = app
        .compare_revisions(&main, "HEAD^", "HEAD", ComparisonMode::Between)
        .unwrap();
    assert_eq!(comparison.files.len(), 1);
    let file = comparison.files.into_iter().next().unwrap();
    assert_eq!(file.status, 'R');
    let details = app
        .file_details(
            &main,
            FileDetailsSource::Comparison {
                start: comparison.start,
                end: comparison.end,
                path: file.path,
                previous_path: file.previous_path,
                path_bytes: file.path_bytes,
                previous_path_bytes: file.previous_path_bytes,
                status: file.status,
            },
        )
        .unwrap();
    let before = details.before.unwrap();
    let after = details.after.unwrap();
    assert_eq!(before.path, "images/source.gif");
    assert_eq!(before.format, Some("GIF"));
    assert_eq!(before.byte_size, Some(gif.len() as u64));
    assert_eq!(after.path, "images/destination.png");
    assert_eq!(after.format, Some("PNG"));
    assert_eq!(after.byte_size, Some(png.len() as u64));
    assert!(before.preview.is_some() && after.preview.is_some());
}

#[test]
fn ongoing_review_tracks_each_patch_in_its_worktree_and_preserves_only_current_marks() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::write(main.join(".gitignore"), "*.local\n").unwrap();
    fs::write(main.join("shared.local"), "committed\n").unwrap();
    git(&main, &["add", ".gitignore"]);
    git(&main, &["add", "-f", "shared.local"]);
    git(&main, &["commit", "-m", "Initial commit"]);
    git(&main, &["worktree", "add", "-b", "topic", "../linked"]);
    let linked = temp.path().join("linked");
    for checkout in [&main, &linked] {
        fs::write(checkout.join("shared.local"), "index\n").unwrap();
        git(checkout, &["add", "shared.local"]);
        fs::write(checkout.join("shared.local"), "worktree\n").unwrap();
        fs::write(checkout.join("new file.txt"), "new content\n").unwrap();
        fs::write(checkout.join("ignore-me.local"), "hidden\n").unwrap();
    }

    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());
    app.register_project(&main).unwrap();
    let patches = app.open_worktree_review(&main).unwrap();
    assert_eq!(patches.len(), 3);
    let staged = &patches[0];
    let unstaged = &patches[1];
    let added = &patches[2];
    assert_eq!(staged.side, PatchSide::Staged);
    assert_eq!(unstaged.side, PatchSide::Unstaged);
    assert_eq!(added.side, PatchSide::Unstaged);
    assert_eq!(staged.file.path, "shared.local");
    assert_eq!(unstaged.file.path, "shared.local");
    assert!(staged.file.patch.contains("-committed\n+index\n"));
    assert!(unstaged.file.patch.contains("-index\n+worktree\n"));
    assert_eq!(staged.after, unstaged.before);
    assert_eq!(
        staged.after.as_ref().unwrap().object_id,
        git(&main, &["rev-parse", ":shared.local"])
    );
    assert_eq!(added.file.status, 'A');
    assert_eq!(added.file.path, "new file.txt");
    assert!(added.file.patch.contains("+new content\n"));
    assert_eq!(added.before, None);
    assert_eq!(
        added.after.as_ref().unwrap().object_id,
        git(&main, &["hash-object", "new file.txt"])
    );

    let marked = app
        .set_worktree_patch_reviewed(&main, &staged.fingerprint, true)
        .unwrap();
    assert!(marked[0].reviewed);
    assert!(!marked[1].reviewed);
    app.set_worktree_patch_reviewed(&main, &unstaged.fingerprint, true)
        .unwrap();
    app.set_worktree_patch_reviewed(&main, &added.fingerprint, true)
        .unwrap();
    assert!(
        app.open_worktree_review(&linked)
            .unwrap()
            .iter()
            .all(|patch| !patch.reviewed)
    );
    drop(app);

    let app = Application::new(database);
    assert!(
        app.open_worktree_review(&main)
            .unwrap()
            .iter()
            .all(|patch| patch.reviewed)
    );
    fs::write(main.join("shared.local"), "new worktree contents\n").unwrap();
    let refreshed = app
        .set_worktree_patch_reviewed(&main, &unstaged.fingerprint, true)
        .unwrap();
    assert!(refreshed[0].reviewed);
    assert!(!refreshed[1].reviewed);
    assert!(refreshed[2].reviewed);
    assert_ne!(refreshed[1].fingerprint, unstaged.fingerprint);
    let refreshed = app
        .set_worktree_patch_reviewed(&main, &staged.fingerprint, false)
        .unwrap();
    assert!(!refreshed[0].reviewed);
    assert!(refreshed[2].reviewed);

    fs::write(main.join("shared.local"), "worktree\n").unwrap();
    assert!(!app.open_worktree_review(&main).unwrap()[1].reviewed);
}

#[test]
fn conflicts_and_binary_changes_remain_reviewable_and_lose_marks_when_edited() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::write(main.join("conflict.txt"), "original\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Initial commit"]);
    git(&main, &["switch", "-c", "topic"]);
    fs::write(main.join("conflict.txt"), "topic\n").unwrap();
    git(&main, &["commit", "-am", "Topic edit"]);
    git(&main, &["switch", "main"]);
    fs::write(main.join("conflict.txt"), "main\n").unwrap();
    git(&main, &["commit", "-am", "Main edit"]);
    let merge = Command::new("git")
        .current_dir(&main)
        .args(["merge", "topic"])
        .output()
        .unwrap();
    assert!(!merge.status.success());
    fs::write(main.join("binary.bin"), b"\0a").unwrap();

    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let patches = app.open_worktree_review(&main).unwrap();
    assert_eq!(patches.len(), 2);
    let binary = &patches[0];
    assert_eq!(binary.file.path, "binary.bin");
    assert!(binary.file.patch.contains("Binary files"));
    let conflict = &patches[1];
    assert_eq!(conflict.side, PatchSide::Unstaged);
    assert_eq!(conflict.file.path, "conflict.txt");
    assert_eq!(conflict.file.status, 'U');
    assert!(conflict.file.patch.contains("<<<<<<< HEAD"));
    let details = app
        .file_details(&main, worktree_source(conflict))
        .unwrap();
    assert_eq!(details.before.unwrap().byte_size, Some(5));
    for patch in &patches {
        app.set_worktree_patch_reviewed(&main, &patch.fingerprint, true)
            .unwrap();
    }
    fs::write(main.join("binary.bin"), b"\0b").unwrap();
    fs::write(main.join("conflict.txt"), "main\n").unwrap();
    let refreshed = app.open_worktree_review(&main).unwrap();
    assert_eq!(refreshed.len(), 2);
    assert_ne!(refreshed[0].after, binary.after);
    assert_eq!(refreshed[1].file.status, 'U');
    assert!(refreshed.iter().all(|patch| !patch.reviewed));
}

fn configure_user(main: &Path) {
    git(main, &["config", "user.name", "Diffest Tests"]);
    git(main, &["config", "user.email", "tests@example.com"]);
}

#[test]
fn adding_a_linked_checkout_selects_it_and_registers_one_project_across_restarts() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial commit"]);
    git(
        &main,
        &["worktree", "add", "-b", "topic", "../linked checkout"],
    );
    let linked = temp.path().join("linked checkout").canonicalize().unwrap();
    let database = temp.path().join("app-data/diffest.sqlite3");
    let app = Application::new(database.clone());

    assert!(app.register_project(&temp.path().join("missing")).is_err());
    assert!(app.list_projects().unwrap().is_empty());

    let registered = app.register_project(&linked).unwrap();
    assert_eq!(registered.checkout, linked);
    assert_eq!(
        registered.project.main_checkout.as_deref(),
        Some(main.as_path())
    );
    assert_eq!(registered.project.worktrees.len(), 2);

    let registered_again = app.register_project(&main).unwrap();
    assert_eq!(registered_again.checkout, main);
    assert_eq!(registered_again.project.id, registered.project.id);

    let reopened = Application::new(database).list_projects().unwrap();
    assert_eq!(reopened.len(), 1);
    assert_eq!(reopened[0].id, registered.project.id);
    assert_eq!(reopened[0].worktrees[0].branch.as_deref(), Some("main"));
    assert_eq!(reopened[0].worktrees[1].path, linked);
    assert_eq!(reopened[0].worktrees[1].branch.as_deref(), Some("topic"));
}

#[test]
fn github_repositories_share_the_sidebar_with_local_checkouts() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    git(
        &checkout,
        &["remote", "add", "origin", "git@github.com:acme/local.git"],
    );
    git(
        &checkout,
        &["remote", "add", "upstream", "https://github.com/acme/parent.git"],
    );
    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());
    let local = app.register_project(&checkout).unwrap().project;
    let reused = app.register_github_project(Some(7), 41, "ACME/Local").unwrap();
    assert_eq!(reused.id, local.id);
    assert_eq!(reused.main_checkout.as_deref(), Some(checkout.as_path()));
    assert_eq!(app.list_projects().unwrap().len(), 1);
    assert_eq!(local.github_remotes[0].name, "origin");
    assert_eq!(local.github_remotes[1].full_name, "acme/parent");
    let reused_parent = app.register_github_project(None, 44, "ACME/Parent").unwrap();
    assert_eq!(reused_parent.id, local.id);
    let remote = app.register_github_project(Some(7), 42, "acme/remote").unwrap();
    assert_ne!(local.id, remote.id);
    assert!(remote.main_checkout.is_none());
    assert!(remote.last_known_checkout.is_none());
    assert!(remote.worktrees.is_empty());
    assert!(remote.worktree_error.is_none());
    app.rename_project(remote.id, "Review queue").unwrap();
    app.save_project_sidebar(&[], &[remote.id, local.id], None)
        .unwrap();

    let app = Application::new(database);
    let projects = app.list_projects().unwrap();
    assert_eq!(projects.len(), 2);
    let serialized = serde_json::to_value(&projects).unwrap();
    assert_eq!(
        serialized[0]["githubRepository"],
        serde_json::json!({ "fullName": "acme/local" })
    );
    assert_eq!(
        serialized[1]["githubRepository"],
        serde_json::json!({ "accountId": 7, "id": 42, "fullName": "acme/remote" })
    );
    assert_eq!(projects[1].name, "Review queue");
    assert_eq!(projects[1].pin_position, Some(0));
    app.save_project_sidebar(
        &[remote.id, local.id],
        &[local.id],
        Some(ProjectVisibility {
            project_id: remote.id,
            removed: true,
        }),
    )
    .unwrap();
    assert_eq!(app.list_projects().unwrap().len(), 1);
    let restored = app.register_github_project(Some(7), 42, "acme/new-name").unwrap();
    assert_eq!(restored.id, remote.id);
    assert_eq!(restored.name, "Review queue");
    assert_eq!(
        restored.github_repository.unwrap().full_name,
        "acme/new-name"
    );
    let other_account = app.register_github_project(Some(8), 42, "acme/new-name").unwrap();
    assert_ne!(other_account.id, restored.id);
    assert_eq!(other_account.name, "new-name");

    let public = app.register_github_project(None, 43, "acme/public").unwrap();
    let reopened = app
        .list_projects()
        .unwrap()
        .into_iter()
        .find(|item| item.id == public.id)
        .unwrap();
    assert_eq!(
        serde_json::to_value(reopened).unwrap()["githubRepository"],
        serde_json::json!({ "id": 43, "fullName": "acme/public" })
    );
}

#[cfg(unix)]
#[test]
fn discovers_github_repositories_through_ssh_aliases() {
    use std::{env, os::unix::fs::PermissionsExt};

    const FIXTURE: &str = "DIFFEST_TEST_GITHUB_SSH_ALIASES";
    if let Some(root) = env::var_os(FIXTURE) {
        let root = PathBuf::from(root);
        let checkout = init_project(&root);
        let origin = "git@github-work:acme/widget.git";
        git(&checkout, &["remote", "add", "origin", origin]);
        git(
            &checkout,
            &[
                "remote",
                "add",
                "upstream",
                "ssh://team@github%2D443:443/acme/upstream.git",
            ],
        );
        git(
            &checkout,
            &[
                "remote",
                "add",
                "brackets",
                "git@[github+work]:acme/another.git",
            ],
        );
        git(
            &checkout,
            &["remote", "add", "other", "git@other-host:acme/other.git"],
        );
        git(
            &checkout,
            &[
                "remote",
                "add",
                "redirected",
                "git@github.com:acme/other.git",
            ],
        );

        let app = Application::new(root.join("diffest.sqlite3"));
        let project = app.register_project(&checkout).unwrap().project;
        let reopened = app.list_projects().unwrap().pop().unwrap();
        for project in [&project, &reopened] {
            assert_eq!(
                project.github_repository.as_ref().unwrap().full_name,
                "acme/widget"
            );
            let remotes: Vec<_> = project
                .github_remotes
                .iter()
                .map(|remote| (remote.name.as_str(), remote.full_name.as_str()))
                .collect();
            assert_eq!(
                remotes,
                [
                    ("origin", "acme/widget"),
                    ("brackets", "acme/another"),
                    ("upstream", "acme/upstream"),
                ]
            );
        }
        assert_eq!(
            app.register_github_project(None, 42, "acme/widget")
                .unwrap()
                .id,
            project.id
        );
        assert_eq!(git(&checkout, &["remote", "get-url", "origin"]), origin);

        git(
            &checkout,
            &["remote", "add", "slow", "git@slow-host:acme/slow.git"],
        );
        let started = std::time::Instant::now();
        let refreshed = app.list_projects().unwrap().pop().unwrap();
        assert!(
            !refreshed
                .github_remotes
                .iter()
                .any(|remote| remote.name == "slow")
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        return;
    }

    let temp = tempfile::tempdir().unwrap();
    let ssh = temp.path().join("ssh");
    fs::write(
        &ssh,
        r#"#!/bin/sh
[ "$1" = -G ] || exit 1
[ -d .git ] || exit 1
for destination do :; done
case "$destination" in
    git@github-work|git@github+work) printf '%s\n' 'hostname github.com' ;;
    team@github-443)
        case " $* " in *' -p 443 '*) printf '%s\n' 'hostname ssh.github.com' ;; esac ;;
    git@other-host|git@github.com) printf '%s\n' 'hostname gitlab.com' ;;
    git@slow-host) exec sleep 15 ;;
esac
"#,
    )
    .unwrap();
    fs::set_permissions(&ssh, fs::Permissions::from_mode(0o700)).unwrap();
    let path = env::var_os("PATH").unwrap();
    let path = env::join_paths(std::iter::once(temp.path().into()).chain(env::split_paths(&path)))
        .unwrap();
    // Run with a private PATH so the SSH fixture does not affect other tests.
    let output = Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            "discovers_github_repositories_through_ssh_aliases",
        ])
        .env("PATH", path)
        .env(FIXTURE, temp.path())
        .output()
        .unwrap();
    let result = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success() && result.contains("1 passed"),
        "{result}"
    );
}

#[test]
fn cloning_registers_a_checkout_and_preserves_existing_destinations() {
    let temp = tempfile::tempdir().unwrap();
    let source = init_project(temp.path());
    fs::write(source.join("README.md"), "cloned content").unwrap();
    git(&source, &["add", "."]);
    git(&source, &["commit", "-m", "initial"]);
    let parent = tempfile::tempdir_in(temp.path()).unwrap();
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let source = source.to_str().unwrap();

    let registered = app
        .clone_project(source, parent.path(), "checkout")
        .unwrap();
    assert_eq!(
        fs::read_to_string(registered.checkout.join("README.md")).unwrap(),
        "cloned content"
    );
    assert_eq!(app.list_projects().unwrap()[0].id, registered.project.id);
    assert!(
        app.clone_project(source, parent.path(), "checkout")
            .is_err()
    );
    assert!(
        app.clone_project(source, parent.path(), "../elsewhere")
            .is_err()
    );
    assert!(
        app.clone_project("missing-source", parent.path(), "failed")
            .is_err()
    );
    assert!(!parent.path().join("failed").exists());
    assert!(registered.checkout.join(".git").is_dir());
    assert_eq!(app.list_projects().unwrap().len(), 1);
}

#[test]
fn project_icons_follow_checkout_files_across_restarts_and_reset_to_automatic() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());
    let id = app.register_project(&checkout).unwrap().project.id;
    let folder = checkout.join("apps/desktop/static");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("favicon.svg"), "<svg/>").unwrap();
    fs::write(checkout.join("favicon.png"), "invalid").unwrap();
    fs::write(
        checkout.join("logo.svg"),
        format!("<svg/>{}", " ".repeat(512 * 1024)),
    )
    .unwrap();
    let icons = app.project_icons(id).unwrap();
    assert!(icons.choice.is_none());
    assert_eq!(icons.files.len(), 1);
    assert_eq!(icons.files[0].path, "apps/desktop/static/favicon.svg");

    let custom = folder.join("brand.svg");
    fs::write(&custom, "<svg/>").unwrap();
    let picked = IconFile::from_selection(Some(&checkout), &custom).unwrap();
    assert!(!picked.external);
    assert_eq!(picked.path, "apps/desktop/static/brand.svg");
    app.save_project_icon(id, Some(ProjectIcon::File { path: picked.path }))
        .unwrap();
    let reopened = Application::new(database);
    fs::write(&custom, "<svg><circle/></svg>").unwrap();
    let icons = reopened.project_icons(id).unwrap();
    assert_ne!(icons.selected.unwrap().src, picked.src);
    assert_eq!(icons.files.len(), 1);
    fs::remove_file(custom).unwrap();
    let missing = reopened.project_icons(id).unwrap();
    assert!(missing.selected.is_none());
    assert!(matches!(missing.choice, Some(ProjectIcon::File { .. })));
    reopened.save_project_icon(id, None).unwrap();
    assert!(reopened.project_icons(id).unwrap().choice.is_none());
}

#[test]
fn project_icons_keep_local_copies_and_symbol_choices_per_project() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let local = app.register_project(&checkout).unwrap().project.id;
    let remote = app
        .register_github_project(None, 42, "acme/demo")
        .unwrap()
        .id;
    let external = temp.path().join("other.svg");
    fs::write(&external, "<svg/>").unwrap();
    let file = IconFile::from_selection(Some(&checkout), &external).unwrap();
    assert!(file.external);
    assert_eq!(file.path, "other.svg");
    app.save_project_icon(
        local,
        Some(ProjectIcon::Image {
            name: file.path,
            src: file.src.clone(),
        }),
    )
    .unwrap();
    fs::remove_file(external).unwrap();
    app.save_project_icon(
        remote,
        Some(ProjectIcon::Lucide {
            name: "rocket".into(),
            color: "Teal".into(),
        }),
    )
    .unwrap();
    app.save_project_sidebar(&[], &[remote, local], None)
        .unwrap();
    assert!(
        matches!(app.project_icons(local).unwrap().choice, Some(ProjectIcon::Image { src, .. }) if src == file.src)
    );
    assert!(
        matches!(app.project_icons(remote).unwrap().choice, Some(ProjectIcon::Lucide { name, color }) if name == "rocket" && color == "Teal")
    );
    assert!(
        app.save_project_icon(
            local,
            Some(ProjectIcon::File {
                path: "../other.svg".into()
            })
        )
        .is_err()
    );
}

#[test]
fn project_icons_ignore_a_folder_that_replaced_the_checkout() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let id = app.register_project(&checkout).unwrap().project.id;
    fs::rename(&checkout, temp.path().join("moved")).unwrap();
    fs::create_dir(&checkout).unwrap();
    fs::write(checkout.join("favicon.svg"), "<svg/>").unwrap();
    assert!(app.project_icon_root(id).unwrap().is_none());
    assert!(app.project_icons(id).unwrap().files.is_empty());
}

#[cfg(unix)]
#[test]
fn project_icons_skip_links_outside_the_checkout() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let id = app.register_project(&checkout).unwrap().project.id;
    let external = temp.path().join("outside.svg");
    fs::write(&external, "<svg/>").unwrap();
    std::os::unix::fs::symlink(&external, checkout.join("favicon.svg")).unwrap();
    assert!(app.project_icons(id).unwrap().files.is_empty());
}

#[test]
fn project_sidebar_persists_pin_order_removal_and_restoration() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    let another_dir = temp.path().join("another");
    fs::create_dir(&another_dir).unwrap();
    let another = init_project(&another_dir);
    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());
    let first = app.register_project(&main).unwrap().project.id;
    let second = app.register_project(&another).unwrap().project.id;
    assert_eq!(app.list_projects().unwrap()[0].pin_position, None);

    app.save_project_sidebar(&[], &[second, first], None)
        .unwrap();
    let app = Application::new(database);
    let projects = app.list_projects().unwrap();
    assert_eq!(projects[0].pin_position, Some(1));
    assert_eq!(projects[1].pin_position, Some(0));

    let visibility = |removed| {
        Some(ProjectVisibility {
            project_id: second,
            removed,
        })
    };
    assert!(
        app.save_project_sidebar(&[], &[], visibility(true))
            .is_err()
    );
    assert!(
        app.save_project_sidebar(&[second, first], &[i64::MAX], visibility(true))
            .is_err()
    );
    assert_eq!(app.list_projects().unwrap()[1].pin_position, Some(0));
    app.save_project_sidebar(&[second, first], &[first], visibility(true))
        .unwrap();
    assert_eq!(app.list_projects().unwrap().len(), 1);
    assert!(app.require_registered_checkout(&another, false).is_err());
    assert!(another.join(".git").is_dir());

    app.save_project_sidebar(&[first], &[second, first], visibility(false))
        .unwrap();
    assert_eq!(app.list_projects().unwrap()[1].pin_position, Some(0));
    assert!(app.require_registered_checkout(&another, false).is_ok());

    app.save_project_sidebar(&[second, first], &[first], visibility(true))
        .unwrap();
    let added_back = app.register_project(&another).unwrap().project;
    assert_eq!(added_back.id, second);
    assert_eq!(added_back.pin_position, None);
}

#[test]
fn project_display_name_survives_reopening_and_reregistering_the_checkout() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());
    let registered = app.register_project(&checkout).unwrap();
    let id = registered.project.id;
    let git_status = git(&checkout, &["status", "--porcelain"]);

    assert!(app.rename_project(id, "  ").is_err());
    assert!(app.rename_project(i64::MAX, "Unknown").is_err());
    assert_eq!(
        app.rename_project(id, "  My workspace  ").unwrap(),
        "My workspace"
    );

    let app = Application::new(database);
    let projects = app.list_projects().unwrap();
    assert_eq!(projects[0].id, id);
    assert_eq!(projects[0].name, "My workspace");
    assert_eq!(projects[0].main_checkout.as_deref(), Some(checkout.as_path()));
    assert_eq!(projects[0].worktrees[0].path, checkout);
    assert_eq!(git(&checkout, &["status", "--porcelain"]), git_status);
    assert_eq!(
        app.register_project(&checkout).unwrap().project.name,
        "My workspace"
    );

    fs::rename(&checkout, temp.path().join("moved")).unwrap();
    let unavailable = app.list_projects().unwrap().remove(0);
    assert_eq!(unavailable.name, "My workspace");
    assert_eq!(unavailable.main_checkout, None);
    assert_eq!(
        unavailable.last_known_checkout.as_deref(),
        Some(checkout.as_path())
    );
}

#[test]
fn a_removed_project_keeps_its_saved_comparison_during_startup_cleanup() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    git(
        &checkout,
        &["commit", "--allow-empty", "-m", "Initial commit"],
    );
    git(&checkout, &["switch", "-c", "topic"]);
    fs::write(checkout.join("review.txt"), "Review me\n").unwrap();
    git(&checkout, &["add", "review.txt"]);
    git(&checkout, &["commit", "-m", "Create file"]);
    let topic = git(&checkout, &["rev-parse", "HEAD"]);
    git(&checkout, &["switch", "main"]);
    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());
    let project_id = app.register_project(&checkout).unwrap().project.id;
    let open = |app: &Application| {
        app.open_comparison(&checkout, "main", "topic", ComparisonMode::Between, false)
            .unwrap()
    };
    let comparison = open(&app);
    app.start_comparison_review(
        &checkout,
        &comparison.selection,
        &comparison.comparison,
        None,
        0,
    )
    .unwrap();
    app.leave_comparison_review().unwrap();
    app.save_project_sidebar(
        &[],
        &[],
        Some(ProjectVisibility {
            project_id,
            removed: true,
        }),
    )
    .unwrap();
    git(&checkout, &["branch", "-D", "topic"]);

    let reopened = Application::new(database);
    reopened.clean_comparison_reviews().unwrap();
    git(&checkout, &["branch", "topic", &topic]);
    reopened.register_project(&checkout).unwrap();
    assert_eq!(open(&reopened).progress.unwrap().reviewed_files, [0]);
}

#[test]
fn reopening_a_project_with_separate_git_metadata_uses_its_registered_checkout() {
    let temp = tempfile::tempdir().unwrap();
    let main = temp.path().join("separate checkout");
    fs::create_dir(&main).unwrap();
    let main = main.canonicalize().unwrap();
    git(
        &main,
        &["init", "-b", "main", "--separate-git-dir", "../git-storage"],
    );
    configure_user(&main);
    git(&main, &["commit", "--allow-empty", "-m", "Initial commit"]);
    git(
        &main,
        &["worktree", "add", "-b", "topic", "../linked checkout"],
    );
    let linked = temp.path().join("linked checkout").canonicalize().unwrap();
    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());

    let first = app.register_project(&linked).unwrap();
    assert!(first.project.main_checkout.is_none());
    assert_eq!(first.project.worktrees.len(), 1);
    assert_eq!(first.project.worktrees[0].path, linked);
    assert!(first.project.worktree_error.is_some());
    assert!(app.list_projects().unwrap()[0].main_checkout.is_none());

    let registration = app.register_project(&main).unwrap();
    assert_eq!(registration.project.id, first.project.id);
    assert_eq!(registration.project.worktrees[0].path, main);
    assert!(registration.project.worktree_error.is_none());
    let sibling = app.register_project(&linked).unwrap();
    assert_eq!(sibling.project.id, registration.project.id);
    assert_eq!(sibling.project.worktrees[0].path, main);
    assert_eq!(sibling.project.worktrees[1].path, linked);
    let reopened = Application::new(database).list_projects().unwrap();
    assert_eq!(reopened[0].worktrees[0].path, main);
}

#[test]
fn linked_checkout_registration_recovers_the_main_checkout_from_git_config() {
    let temp = tempfile::tempdir().unwrap();
    let main = temp.path().join("main checkout");
    fs::create_dir(&main).unwrap();
    let main = main.canonicalize().unwrap();
    git(
        &main,
        &["init", "-b", "main", "--separate-git-dir", "../git-storage"],
    );
    git(&main, &["config", "core.worktree", "../main checkout"]);
    configure_user(&main);
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    git(&main, &["worktree", "add", "-b", "topic", "../linked"]);
    let linked = temp.path().join("linked").canonicalize().unwrap();

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    let registration = app.register_project(&linked).unwrap();
    assert_eq!(
        registration.project.main_checkout.as_deref(),
        Some(main.as_path())
    );
    assert_eq!(registration.project.worktrees[0].path, main);
    assert_eq!(registration.project.worktrees[1].path, linked);
    assert!(registration.project.worktree_error.is_none());
}

#[test]
fn branch_choices_use_the_default_branch_and_distinguish_different_tips() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    fs::write(checkout.join("tracked.txt"), "initial\n").unwrap();
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "Initial"]);
    git(&checkout, &["branch", "trunk"]);
    git(
        &checkout,
        &["update-ref", "refs/remotes/origin/trunk", "HEAD"],
    );
    git(
        &checkout,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/trunk",
        ],
    );
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let synced = app.open_worktree(&checkout).unwrap();
    assert_eq!(synced.default_branch.as_deref(), Some("refs/heads/trunk"));
    assert_eq!(synced.current_branch.as_deref(), Some("refs/heads/main"));
    assert!(synced.remote_branches.is_empty());

    fs::write(checkout.join("tracked.txt"), "remote change\n").unwrap();
    git(&checkout, &["commit", "-am", "Remote change"]);
    git(
        &checkout,
        &["update-ref", "refs/remotes/origin/trunk", "HEAD"],
    );
    let diverged = app.open_worktree(&checkout).unwrap();
    assert_eq!(diverged.remote_branches, ["origin/trunk"]);
    assert!(diverged.branches.iter().any(|name| name == "trunk"));
}

#[test]
fn first_review_mark_saves_the_working_tree_snapshot_without_changing_the_index() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    fs::write(checkout.join("tracked.txt"), "original\n").unwrap();
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "Base"]);
    fs::write(checkout.join("tracked.txt"), "staged\n").unwrap();
    git(&checkout, &["add", "tracked.txt"]);
    fs::write(checkout.join("tracked.txt"), "working\n").unwrap();
    fs::write(checkout.join("new.txt"), "untracked\n").unwrap();

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let hooks = checkout.join(".git/hooks");
        fs::create_dir_all(&hooks).unwrap();
        let hook = hooks.join("post-index-change");
        fs::write(&hook, "#!/bin/sh\ntouch unexpected-hook.txt\n").unwrap();
        fs::set_permissions(hook, fs::Permissions::from_mode(0o755)).unwrap();
    }

    let app = Application::new(temp.path().join("diffest.sqlite3"));
    app.register_project(&checkout).unwrap();
    let comparison = app
        .compare_revisions(&checkout, "HEAD", "Working tree", ComparisonMode::Between)
        .unwrap();
    assert!(!checkout.join("unexpected-hook.txt").exists());
    assert!(
        !Command::new("git")
            .current_dir(&checkout)
            .args(["cat-file", "-e", &comparison.end])
            .status()
            .unwrap()
            .success()
    );
    assert_eq!(git(&checkout, &["show", ":tracked.txt"]), "staged");
    assert_eq!(comparison.files.len(), 2);
    assert!(
        comparison
            .files
            .iter()
            .any(|file| file.patch.contains("+working"))
    );
    assert!(
        app.find_commit_review(&checkout, &comparison)
            .unwrap()
            .is_none()
    );
    assert!(
        app.start_commit_review(&checkout, &comparison, None, 2)
            .is_err()
    );
    assert!(
        app.find_commit_review(&checkout, &comparison)
            .unwrap()
            .is_none()
    );

    let first = app
        .start_commit_review(&checkout, &comparison, None, 0)
        .unwrap();
    assert_eq!(first.reviewed_files, [0]);
    let again = app
        .start_commit_review(&checkout, &comparison, None, 1)
        .unwrap();
    assert_eq!(again.summary.id, first.summary.id);
    let resumed = app
        .find_commit_review(&checkout, &comparison)
        .unwrap()
        .unwrap();
    assert_eq!(resumed.reviewed_files, [0, 1]);

    fs::write(checkout.join("tracked.txt"), "other edit\n").unwrap();
    let changed = app
        .compare_revisions(&checkout, "HEAD", "Working tree", ComparisonMode::Between)
        .unwrap();
    assert!(
        app.find_commit_review(&checkout, &changed)
            .unwrap()
            .is_none()
    );
    let original = app.open_commit_review(&checkout, first.summary.id).unwrap();
    assert!(
        original
            .comparison
            .files
            .iter()
            .any(|file| file.patch.contains("+working"))
    );
    let details = app
        .file_details(
            &checkout,
            FileDetailsSource::Comparison {
                start: original.comparison.start,
                end: original.comparison.end,
                path: "tracked.txt".into(),
                previous_path: None,
                path_bytes: None,
                previous_path_bytes: None,
                status: 'M',
            },
        )
        .unwrap();
    assert_eq!(details.after.unwrap().byte_size, Some(8));
}

#[test]
fn commit_history_can_page_past_the_loaded_window_and_back() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial commit"]);
    let root = git(&main, &["rev-parse", "HEAD"]);
    for _ in 0..300 {
        git(&main, &["commit", "--allow-empty", "-m", "Another commit"]);
    }
    let head = git(&main, &["rev-parse", "HEAD"]);

    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let first = app.open_commit_history(&main, None).unwrap();
    assert_eq!(first.total, 301);
    assert_eq!(first.commits.len(), 100);
    assert_eq!(first.commits[0].id, head);
    let tip = first.tip.unwrap();
    let last = app.commit_history_page(&main, &tip, 300).unwrap();
    assert_eq!(last.offset, 300);
    assert_eq!(last.commits.len(), 1);
    assert_eq!(last.commits[0].id, root);

    let first_again = app.commit_history_page(&main, &tip, 0).unwrap();
    assert_eq!(first_again.commits[0].id, head);
    let restored = app.open_commit_history(&main, Some(&root)).unwrap();
    assert_eq!(restored.selected_index, Some(300));
    assert_eq!(restored.commits[300 - restored.offset].id, root);

    let message = temp.path().join("message.txt");
    fs::write(&message, format!("New tip {}", "x".repeat(17 * 1024 * 1024))).unwrap();
    git(&main, &["commit", "--allow-empty", "-F", message.to_str().unwrap()]);
    let updated = app.open_commit_history(&main, None).unwrap();
    assert_eq!(updated.total, 302);
    assert!(updated.commits[0].subject.starts_with("New tip "));
    assert!(updated.commits[0].subject.ends_with('…'));
    assert!(app.commit_history_page(&main, &tip, 0).is_err());
}

#[test]
fn comparing_diverged_branches_uses_effective_commits_and_returns_each_files_patch() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::write(main.join("old name.txt"), "Rename this file\n").unwrap();
    fs::write(main.join("remove.txt"), "Delete this file\n").unwrap();
    fs::write(main.join("type.txt"), "Alternate file type\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Common ancestor"]);
    let ancestor = git(&main, &["rev-parse", "HEAD"]);

    git(
        &main,
        &["worktree", "add", "-b", "topic", "../linked checkout"],
    );
    let linked = temp.path().join("linked checkout");
    fs::write(main.join("main-only.txt"), "Only on main\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Main change"]);
    let main_tip = git(&main, &["rev-parse", "HEAD"]);

    git(&linked, &["mv", "old name.txt", "new name.txt"]);
    git(&linked, &["rm", "remove.txt"]);
    fs::write(linked.join("topic-only.txt"), "diff --git inside a hunk\n").unwrap();
    git(&linked, &["add", "."]);
    let blob = git(&linked, &["rev-parse", "HEAD:type.txt"]);
    git(
        &linked,
        &[
            "update-index",
            "--cacheinfo",
            &format!("120000,{blob},type.txt"),
        ],
    );
    git(&linked, &["commit", "-m", "Topic changes"]);
    let topic_tip = git(&linked, &["rev-parse", "HEAD"]);

    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let revisions = app.open_worktree(&linked).unwrap();
    assert_eq!(revisions.branches, ["main", "topic"]);
    assert_eq!(
        app.open_commit_history(&linked, None)
            .unwrap()
            .commits
            .iter()
            .map(|commit| (
                commit.id.as_str(),
                commit.subject.as_str(),
                commit.author.as_str(),
            ))
            .collect::<Vec<_>>(),
        [
            (topic_tip.as_str(), "Topic changes", "Diffest Tests"),
            (ancestor.as_str(), "Common ancestor", "Diffest Tests"),
        ]
    );

    let between = app
        .compare_revisions(&linked, "refs/heads/main", "HEAD", ComparisonMode::Between)
        .unwrap();
    assert_eq!(between.start, main_tip);
    assert_eq!(between.end, topic_tip);
    assert!(
        between
            .files
            .iter()
            .any(|file| file.path == "main-only.txt" && file.status == 'D')
    );

    let divergence = app
        .compare_revisions(
            &main,
            "refs/heads/main",
            "refs/heads/topic",
            ComparisonMode::Divergence,
        )
        .unwrap();
    assert_eq!(divergence.start, ancestor);
    assert_eq!(divergence.end, topic_tip);
    assert_eq!(divergence.files.len(), 4);
    let renamed = divergence
        .files
        .iter()
        .find(|file| file.status == 'R')
        .unwrap();
    assert_eq!(renamed.path, "new name.txt");
    assert_eq!(renamed.previous_path.as_deref(), Some("old name.txt"));
    assert!(
        renamed
            .patch
            .contains("rename from old name.txt\nrename to new name.txt")
    );
    let deleted = divergence
        .files
        .iter()
        .find(|file| file.status == 'D')
        .unwrap();
    assert_eq!(deleted.path, "remove.txt");
    assert!(deleted.patch.contains("-Delete this file"));
    let added = divergence
        .files
        .iter()
        .find(|file| file.status == 'A')
        .unwrap();
    assert_eq!(added.path, "topic-only.txt");
    assert!(added.patch.contains("+diff --git inside a hunk"));
    assert!(!added.patch.contains("Delete this file"));
    let type_change = divergence
        .files
        .iter()
        .find(|file| file.status == 'T')
        .unwrap();
    assert!(type_change.patch.contains("deleted file mode 100644"));
    assert!(type_change.patch.contains("new file mode 120000"));

    let same_branch = app
        .compare_revisions(&linked, &ancestor, &topic_tip, ComparisonMode::Between)
        .unwrap();
    assert_eq!(same_branch.files.len(), 4);
    let identical = app
        .compare_revisions(&linked, &topic_tip, "HEAD", ComparisonMode::Between)
        .unwrap();
    assert!(identical.files.is_empty());
    assert!(
        app.compare_revisions(&linked, "--help", "HEAD", ComparisonMode::Between)
            .is_err()
    );
}

#[test]
fn a_saved_divergence_comparison_reopens_from_a_sibling_after_the_branch_moves() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Common ancestor"]);
    let ancestor = git(&main, &["rev-parse", "HEAD"]);
    git(&main, &["worktree", "add", "-b", "topic", "../linked"]);
    let linked = temp.path().join("linked");

    fs::write(main.join("main.txt"), "Main branch\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Main change"]);
    let main_tip = git(&main, &["rev-parse", "HEAD"]);

    fs::write(linked.join("one.txt"), "First change\n").unwrap();
    fs::write(linked.join("two.txt"), "Second change\n").unwrap();
    git(&linked, &["add", "."]);
    git(&linked, &["commit", "-m", "Topic changes"]);
    let topic_tip = git(&linked, &["rev-parse", "HEAD"]);

    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());
    app.register_project(&main).unwrap();
    let comparison = app
        .compare_revisions(&main, "main", "topic", ComparisonMode::Divergence)
        .unwrap();

    fs::write(linked.join("one.txt"), "Updated branch\n").unwrap();
    git(&linked, &["commit", "-am", "Move topic before saving"]);
    let saved = app.save_commit_review(&main, &comparison).unwrap();
    assert_eq!(
        app.set_commit_file_reviewed(&main, saved, 0, true).unwrap(),
        [0]
    );
    fs::write(linked.join("two.txt"), "Updated after saving\n").unwrap();
    git(&linked, &["commit", "-am", "Move topic after saving"]);
    drop(app);

    let app = Application::new(database);
    let reopened = app.open_commit_review(&linked, saved).unwrap();
    let summary = &reopened.summary;
    assert_eq!(summary.id, saved);
    assert_eq!(summary.base_label, "main");
    assert_eq!(summary.target_label, "topic");
    assert_eq!(summary.file_count, 2);
    assert_eq!(summary.reviewed_count, 1);

    assert_eq!(reopened.comparison.base, main_tip);
    assert_eq!(reopened.comparison.start, ancestor);
    assert_eq!(reopened.comparison.end, topic_tip);
    assert_eq!(reopened.comparison.mode, ComparisonMode::Divergence);
    assert_eq!(reopened.comparison.files.len(), 2);
    assert_eq!(reopened.comparison.files[0].path, "one.txt");
    assert!(
        reopened.comparison.files[0]
            .patch
            .contains("+First change\n")
    );
    assert_eq!(reopened.comparison.files[1].path, "two.txt");
    assert_eq!(
        reopened.comparison.files[1].patch,
        comparison.files[1].patch
    );
    assert_eq!(reopened.reviewed_files, [0]);

    let updated = app
        .update_commit_file_review(&linked, saved, 1, true)
        .unwrap();
    assert_eq!(updated.reviewed_files, [0, 1]);
    let completed = &app.open_commit_review(&linked, saved).unwrap().summary;
    assert_eq!(completed.reviewed_count, completed.file_count);
    assert_eq!(&updated.summary, completed);

    assert!(
        app.set_commit_file_reviewed(&linked, saved, 2, true)
            .is_err()
    );
    assert_eq!(
        app.set_commit_file_reviewed(&linked, saved, 0, false)
            .unwrap(),
        [1]
    );
    assert_eq!(
        app.open_commit_review(&linked, saved)
            .unwrap()
            .summary
            .reviewed_count,
        1
    );

    let other = temp.path().join("other");
    fs::create_dir(&other).unwrap();
    let unrelated = init_project(&other);
    app.register_project(&unrelated).unwrap();
    assert!(app.open_commit_review(&unrelated, saved).is_err());
    assert!(
        app.set_commit_file_reviewed(&unrelated, saved, 1, false)
            .is_err()
    );
    assert_eq!(
        app.open_commit_review(&main, saved).unwrap().reviewed_files,
        [1]
    );
}

#[test]
fn layout_overrides_reopen_with_their_saved_review_or_worktree() {
    use diffest_core::DiffLayout;

    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::write(main.join("changed.txt"), "before\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Before"]);
    fs::write(main.join("changed.txt"), "after\n").unwrap();
    git(&main, &["commit", "-am", "After"]);
    git(&main, &["worktree", "add", "-b", "topic", "../linked"]);
    let linked = temp.path().join("linked");

    let database = temp.path().join("diffest.sqlite3");
    let app = Application::new(database.clone());
    app.register_project(&main).unwrap();
    let comparison = app
        .compare_revisions(&main, "HEAD^", "HEAD", ComparisonMode::Between)
        .unwrap();
    let first = app
        .save_commit_review_with_layout(&main, &comparison, Some(DiffLayout::Split))
        .unwrap();
    let second = app.save_commit_review(&main, &comparison).unwrap();
    app.set_review_layout(&main, Some(second), DiffLayout::Split)
        .unwrap();
    app.set_review_layout(&main, Some(second), DiffLayout::Unified)
        .unwrap();
    let inherited = app.save_commit_review(&main, &comparison).unwrap();
    app.set_review_layout(&main, None, DiffLayout::Split)
        .unwrap();
    drop(app);

    let app = Application::new(database);
    assert_eq!(
        app.read_review_layout(&linked, Some(first)).unwrap(),
        Some(DiffLayout::Split)
    );
    assert_eq!(
        app.read_review_layout(&linked, Some(second)).unwrap(),
        Some(DiffLayout::Unified)
    );
    assert_eq!(
        app.read_review_layout(&linked, Some(inherited)).unwrap(),
        None
    );
    assert_eq!(
        app.read_review_layout(&main, None).unwrap(),
        Some(DiffLayout::Split)
    );
    assert_eq!(app.read_review_layout(&linked, None).unwrap(), None);
    assert!(
        app.set_review_layout(&linked, Some(999), DiffLayout::Split)
            .is_err()
    );
}

#[cfg(unix)]
#[test]
fn worktree_review_stages_the_selected_byte_path_and_reads_its_details() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};

    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    let invalid = main.join(OsStr::from_bytes(b"note-\xff.txt"));
    fs::write(&invalid, "invalid name\n").unwrap();
    fs::write(main.join("note-�.txt"), "valid name\n").unwrap();

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    let patches = app.open_worktree_review(&main).unwrap();
    assert_eq!(patches.len(), 2);
    let patch = patches
        .iter()
        .find(|patch| patch.file.patch.contains("+invalid name\n"))
        .unwrap();
    assert_eq!(patch.file.path, r"note-\xff.txt");
    let details = app
        .file_details(&main, worktree_source(patch))
        .unwrap();
    assert_eq!(details.after.unwrap().byte_size, Some(13));

    app.set_worktree_patch_reviewed(&main, &patch.fingerprint, true)
        .unwrap();
    let result = app.stage_worktree_patch(&main, &patch.fingerprint).unwrap();
    assert_eq!(result.error, None);
    assert!(
        result
            .patches
            .iter()
            .any(|patch| patch.side == PatchSide::Staged
                && patch.reviewed
                && patch.file.patch.contains("+invalid name\n"))
    );
    assert!(
        result
            .patches
            .iter()
            .any(|patch| patch.side == PatchSide::Unstaged
                && !patch.reviewed
                && patch.file.patch.contains("+valid name\n"))
    );
    assert_eq!(git(&main, &["ls-files"]), r#""note-\377.txt""#);
}

#[cfg(unix)]
#[test]
fn a_saved_comparison_keeps_distinct_committed_paths_with_the_same_lossy_spelling() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};

    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    fs::write(
        main.join(OsStr::from_bytes(b"note-\xff.txt")),
        "invalid name\n",
    )
    .unwrap();
    fs::write(main.join("note-�.txt"), "valid name\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Add both files"]);

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&main).unwrap();
    let comparison = app
        .compare_revisions(&main, "HEAD^", "HEAD", ComparisonMode::Between)
        .unwrap();
    let id = app.save_commit_review(&main, &comparison).unwrap();
    let saved = app.open_commit_review(&main, id).unwrap().comparison;
    assert_eq!(saved.files.len(), 2);
    for file in &saved.files {
        let mut request = serde_json::to_value(file).unwrap();
        request["kind"] = "comparison".into();
        request["start"] = saved.start.clone().into();
        request["end"] = saved.end.clone().into();
        let source = serde_json::from_value(request).unwrap();
        let details = app.file_details(&main, source).unwrap();
        let expected = if file.patch.contains("+invalid name\n") {
            13
        } else {
            11
        };
        assert_eq!(details.after.unwrap().byte_size, Some(expected));
    }
}

#[test]
fn large_commit_opens_with_small_files_and_keeps_every_changed_line() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    fs::write(
        main.join("large.txt"),
        "a normal text line\n".repeat(60_000),
    )
    .unwrap();
    fs::write(main.join("small.txt"), "still readable\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Mixed commit"]);
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    app.register_project(&main).unwrap();
    let session = app.open_commit(&main, "HEAD").unwrap();
    let files = &session.comparison.files;
    assert_eq!(files.len(), 2);
    assert!(files[1].patch.contains("+still readable"));
    assert!(serde_json::to_vec(&session).unwrap().len() < 16_384);
    let read = |app: &Application, file: &diffest_core::ChangedFile| {
        let pages = file.pages.as_ref().unwrap();
        assert_eq!((pages.added, pages.removed), (60_000, 0));
        (0..pages.rows.len())
            .map(|page| app.read_patch_page(&pages.key, page).unwrap().text)
            .collect::<String>()
    };
    let expected = git(&main, &["diff", "HEAD^", "HEAD", "--", "large.txt"]) + "\n";
    assert_eq!(read(&app, &files[0]), expected);
    let id = app.save_commit_review(&main, &session.comparison).unwrap();
    drop(session);
    drop(app);
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let saved = app.open_commit_review(&main, id).unwrap();
    assert_eq!(read(&app, &saved.comparison.files[0]), expected);
}

#[test]
fn worktree_review_keeps_large_staged_and_untracked_diffs_reviewable() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    let content = "ordinary text line\n".repeat(46_000);
    for index in 0..10 {
        let path = format!("file-{index}.txt");
        fs::write(main.join(&path), &content).unwrap();
        if index < 5 {
            git(&main, &["add", &path]);
        }
    }
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let patches = app.open_worktree_review(&main).unwrap();
    assert_eq!(patches.len(), 10);
    for patch in &patches {
        assert_eq!(patch.file.pages.as_ref().unwrap().added, 46_000);
    }
    let key = &patches[9].fingerprint;
    app.set_worktree_patch_reviewed(&main, key, true).unwrap();
    fs::write(main.join("file-9.txt"), format!("{content}more\n")).unwrap();
    let result = app.stage_worktree_patch(&main, key).unwrap();
    assert!(result.error.is_some());
    assert!(!result.patches[9].reviewed);
    let key = &result.patches[9].fingerprint;
    app.set_worktree_patch_reviewed(&main, key, true).unwrap();
    let result = app.stage_worktree_patch(&main, key).unwrap();
    assert!(result.error.is_none(), "{:?}", result.error);
    assert_eq!(git(&main, &["show", ":file-9.txt"]).lines().count(), 46_001);
}

#[test]
fn selecting_a_file_skips_unrelated_oversized_worktree_patches() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    fs::write(main.join("selected.txt"), "selected
").unwrap();
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let patches = app.open_worktree_review(&main).unwrap();
    fs::write(main.join("unrelated.txt"), "ordinary text line
".repeat(60_000)).unwrap();

    let details = app.file_details(&main, worktree_source(&patches[0])).unwrap();
    assert_eq!(details.after.unwrap().byte_size, Some(9));
}

#[test]
fn desktop_path_validation_requires_a_registered_worktree_or_project_root() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    git(&main, &["worktree", "add", "-b", "topic", "../linked"]);
    let linked = temp.path().join("linked").canonicalize().unwrap();
    let app = Application::new(temp.path().join("diffest.sqlite3"));

    assert!(app.require_registered_checkout(&main, false).is_err());
    app.register_project(&linked).unwrap();
    assert_eq!(app.require_registered_checkout(&linked, false).unwrap(), linked);
    assert_eq!(app.require_registered_checkout(&main, true).unwrap(), main);
    assert!(app.require_registered_checkout(&linked, true).is_err());
    assert!(app.require_registered_checkout(temp.path(), true).is_err());
}

#[test]
fn selected_worktree_rename_keeps_both_file_versions() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::write(main.join("original.txt"), "rename me
").unwrap();
    git(&main, &["add", "original.txt"]);
    git(&main, &["commit", "-m", "Initial"]);
    git(&main, &["mv", "original.txt", "renamed.txt"]);

    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let patches = app.open_worktree_review(&main).unwrap();
    let details = app.file_details(&main, worktree_source(&patches[0])).unwrap();
    assert_eq!(details.before.unwrap().path, "original.txt");
    assert_eq!(details.after.unwrap().path, "renamed.txt");
}

#[test]
fn many_small_untracked_files_are_reviewable_without_changing_the_index() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    for index in 0..513 {
        fs::write(main.join(format!("untracked-{index}.txt")), "").unwrap();
    }
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    assert_eq!(app.open_worktree_review(&main).unwrap().len(), 513);
    assert!(git(&main, &["ls-files"]).is_empty());
}

#[test]
fn worktree_review_includes_untracked_files_outside_the_sparse_checkout() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::create_dir(main.join("inside")).unwrap();
    fs::write(main.join("inside/tracked"), "original\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Initial"]);
    git(&main, &["sparse-checkout", "set", "--cone", "inside"]);
    fs::write(main.join("inside/tracked"), "modified\n").unwrap();
    fs::create_dir(main.join("outside")).unwrap();
    fs::write(main.join("outside/new.txt"), "outside the cone\n").unwrap();
    let index = git(&main, &["ls-files", "--stage"]);

    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let patches = app.open_worktree_review(&main).unwrap();
    assert_eq!(patches.len(), 2);
    assert_eq!(patches[1].file.path, "outside/new.txt");
    assert!(patches[1].file.patch.contains("+outside the cone"));
    assert_eq!(git(&main, &["ls-files", "--stage"]), index);
}

#[test]
fn fetch_discovers_remote_targets_without_switching_the_checkout() {
    let temp = tempfile::tempdir().unwrap();
    let upstream = init_project(temp.path());
    fs::write(upstream.join("notes.txt"), "initial\n").unwrap();
    git(&upstream, &["add", "notes.txt"]);
    git(&upstream, &["commit", "-m", "Initial"]);

    let checkout = temp.path().join("checkout");
    git(temp.path(), &["clone", "project", "checkout"]);
    let head = git(&checkout, &["rev-parse", "HEAD"]);
    fs::write(checkout.join("notes.txt"), "staged\n").unwrap();
    git(&checkout, &["add", "notes.txt"]);
    fs::write(checkout.join("notes.txt"), "working tree\n").unwrap();
    let index = git(&checkout, &["write-tree"]);

    git(&upstream, &["switch", "-c", "release"]);
    fs::write(upstream.join("notes.txt"), "release\n").unwrap();
    git(&upstream, &["commit", "-am", "Release updates"]);

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    assert!(app.fetch_revisions(&checkout).is_err());
    app.register_project(&checkout).unwrap();
    git(&checkout, &["config", "core.sshCommand", "ssh"]);
    assert!(
        matches!(app.fetch_revisions(&checkout), Err(error) if error.contains("repository-local Git"))
    );
    git(&checkout, &["config", "--unset", "core.sshCommand"]);
    assert!(
        app.open_worktree(&checkout)
            .unwrap()
            .remote_branches
            .is_empty()
    );
    let revisions = app.fetch_revisions(&checkout).unwrap();
    assert_eq!(revisions.branches, ["main"]);
    assert_eq!(revisions.remote_branches, ["origin/release"]);
    assert_eq!(git(&checkout, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(&checkout, &["write-tree"]), index);
    assert_eq!(
        fs::read_to_string(checkout.join("notes.txt")).unwrap(),
        "working tree\n"
    );

    let comparison = app
        .compare_revisions(
            &checkout,
            "HEAD",
            "refs/remotes/origin/release",
            ComparisonMode::Between,
        )
        .unwrap();
    assert_eq!(comparison.files[0].path, "notes.txt");

    let active = app
        .open_comparison(
            &checkout,
            "HEAD",
            "origin/release",
            ComparisonMode::Between,
            false,
        )
        .unwrap();
    let review = app
        .start_comparison_review(&checkout, &active.selection, &active.comparison, None, 0)
        .unwrap();
    git(&checkout, &["tag", "local-only"]);
    git(
        &checkout,
        &[
            "config",
            "--add",
            "remote.origin.fetch",
            "+refs/tags/*:refs/tags/*",
        ],
    );
    git(&upstream, &["switch", "main"]);
    git(&upstream, &["branch", "-D", "release"]);
    assert!(
        app.fetch_background_revisions(&checkout)
            .unwrap()
            .remote_branches
            .is_empty()
    );
    assert_eq!(git(&checkout, &["rev-parse", "local-only"]), head);
    let status = app
        .comparison_update(
            &checkout,
            &active.selection,
            &active.comparison.base,
            &active.comparison.end,
        )
        .unwrap();
    assert!(status == diffest_core::ComparisonUpdate::BranchDeleted);
    assert!(
        app.open_commit_review(&checkout, review.summary.id)
            .is_err()
    );
    assert!(active.comparison.files[0].patch.contains("+release"));
}

#[test]
fn working_tree_comparison_releases_inactive_snapshots_and_reuses_marks() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    let path = checkout.join("notes.txt");
    fs::write(&path, "base\n").unwrap();
    git(&checkout, &["add", "notes.txt"]);
    git(&checkout, &["commit", "-m", "Base"]);
    fs::write(&path, "first edit\n").unwrap();
    fs::write(checkout.join("other.txt"), "keep this review unfinished\n").unwrap();

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&checkout).unwrap();
    let open = || {
        app.open_comparison(
            &checkout,
            "HEAD",
            "Working tree",
            ComparisonMode::Between,
            false,
        )
        .unwrap()
    };
    let size = |comparison: &diffest_core::Comparison| {
        app.file_details(
            &checkout,
            FileDetailsSource::Comparison {
                start: comparison.start.clone(),
                end: comparison.end.clone(),
                path: "notes.txt".into(),
                previous_path: None,
                path_bytes: None,
                previous_path_bytes: None,
                status: 'M',
            },
        )
        .unwrap()
        .after
        .unwrap()
        .byte_size
    };
    let first = open();
    assert_eq!(size(&first.comparison), Some(11));
    fs::write(&path, "second edit\n").unwrap();
    let second = open();
    assert_eq!(size(&first.comparison), None);
    assert_eq!(size(&second.comparison), Some(12));
    app.start_comparison_review(&checkout, &second.selection, &second.comparison, None, 0)
        .unwrap();
    app.leave_comparison_review().unwrap();
    assert_eq!(size(&second.comparison), None);
    let reopened = open();
    assert_eq!(reopened.progress.unwrap().reviewed_files, [0]);
    assert_eq!(size(&reopened.comparison), Some(12));
    assert!(!temp.path().join("reviews.review-objects").exists());
}

#[test]
fn branch_comparisons_resume_pinned_and_refresh_only_unchanged_marks() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    fs::write(checkout.join("first.txt"), "base\n").unwrap();
    fs::write(checkout.join("second.txt"), "base\n").unwrap();
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "Base"]);
    git(&checkout, &["switch", "-c", "topic"]);
    fs::write(checkout.join("first.txt"), "reviewed first\n").unwrap();
    fs::write(checkout.join("second.txt"), "reviewed second\n").unwrap();
    git(&checkout, &["commit", "-am", "Topic"]);
    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&checkout).unwrap();

    let open = |target, refresh| {
        app.open_comparison(
            &checkout,
            "main",
            target,
            ComparisonMode::Divergence,
            refresh,
        )
        .unwrap()
    };
    let initial = open("HEAD", false);
    let old_tip = initial.comparison.end.clone();
    let first = app
        .start_comparison_review(&checkout, &initial.selection, &initial.comparison, None, 0)
        .unwrap();
    app.mark_comparison_file(&checkout, first.summary.id, 1, true)
        .unwrap();
    app.leave_comparison_review().unwrap();
    fs::write(checkout.join("second.txt"), "needs another look\n").unwrap();
    git(&checkout, &["commit", "-am", "Change second file"]);

    let pinned = open("topic", false);
    assert_eq!(pinned.comparison.end, old_tip);
    assert_eq!(pinned.progress.unwrap().reviewed_files, [0, 1]);
    assert_eq!(open("topic", true).progress.unwrap().reviewed_files, [0]);
    assert!(open(&old_tip, false).progress.is_none());
}

#[test]
fn pinned_commit_progress_expires_with_project_limits_and_clears_on_completion() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    fs::write(checkout.join("base.txt"), "base\n").unwrap();
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "Base"]);
    let base = git(&checkout, &["rev-parse", "HEAD"]);
    for file in ["one.txt", "two.txt"] {
        fs::write(checkout.join(file), "added\n").unwrap();
    }
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "More files"]);
    let tip = git(&checkout, &["rev-parse", "HEAD"]);

    let database = temp.path().join("reviews.sqlite3");
    let app = Application::new(database.clone());
    app.register_project(&checkout).unwrap();
    let open = || {
        app.open_comparison(&checkout, &base, &tip, ComparisonMode::Between, false)
            .unwrap()
    };
    let mark_first = || {
        let fresh = open();
        assert!(fresh.progress.is_none());
        app.start_comparison_review(&checkout, &fresh.selection, &fresh.comparison, None, 0)
            .unwrap()
            .summary
            .id
    };
    let age = |days: u32| {
        rusqlite::Connection::open(&database)
            .unwrap()
            .execute(
                "UPDATE comparison_selections SET last_viewed = unixepoch() - ?1 * 86400",
                [days],
            )
            .unwrap();
    };

    assert_eq!(app.review_retention(Some(&checkout)).unwrap().days, 7);
    app.save_review_retention(Some(&checkout), Some(14), None)
        .unwrap();
    mark_first();
    app.leave_comparison_review().unwrap();
    age(8);
    let global_settings = temp.path().join(".diffest");
    fs::create_dir_all(&global_settings).unwrap();
    fs::write(global_settings.join("settings.json"), r#"{"reviewInactivityDays":3}"#).unwrap();
    assert_eq!(open().progress.unwrap().reviewed_files, [0]);
    app.leave_comparison_review().unwrap();
    age(4);
    let inherited = app.save_review_retention(Some(&checkout), None, None).unwrap();
    assert_eq!(inherited.days, 3);
    assert_eq!(inherited.override_days, None);

    let id = mark_first();
    age(10);
    app.save_review_retention(None, Some(1), None).unwrap();
    let completed = app
        .mark_comparison_file(&checkout, id, 1, true)
        .unwrap()
        .unwrap();
    assert_eq!(completed.reviewed_files, [0, 1]);
    app.leave_comparison_review().unwrap();

    let id = mark_first();
    assert!(
        app.mark_comparison_file(&checkout, id, 0, false)
            .unwrap()
            .is_none()
    );
    assert!(open().progress.is_none());

    let fresh = open();
    let batch = app
        .start_comparison_review_with_files(
            &checkout,
            &fresh.selection,
            &fresh.comparison,
            None,
            &[0, 1],
        )
        .unwrap();
    assert_eq!(batch.reviewed_files, [0, 1]);
    let id = batch.summary.id;
    assert!(app.mark_comparison_files(&checkout, id, &[0, 9], false).is_err());
    assert_eq!(open().progress.unwrap().reviewed_files, [0, 1]);
    assert!(app.mark_comparison_files(&checkout, id, &[0, 1], false).unwrap().is_none());
    assert!(open().progress.is_none());
}

#[test]
fn commit_reviews_show_only_the_selected_commit_and_support_the_root() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::write(main.join("first.txt"), "first\n").unwrap();
    fs::write(main.join("other.txt"), "other\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "First"]);
    let root = git(&main, &["rev-parse", "HEAD"]);
    fs::write(main.join("second.txt"), "second\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Second"]);

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&main).unwrap();
    let latest = app.open_commit(&main, "HEAD").unwrap().comparison;
    assert_eq!(latest.start, root);
    assert_eq!(latest.files.len(), 1);
    assert_eq!(latest.files[0].path, "second.txt");

    let initial = app.open_commit(&main, &root).unwrap();
    assert_eq!(initial.comparison.files.len(), 2);
    assert_eq!(initial.comparison.files[0].path, "first.txt");
    assert!(initial.comparison.files[0].patch.contains("+first"));
    app.start_comparison_review(&main, &initial.selection, &initial.comparison, None, 0)
        .unwrap();
    app.leave_comparison_review().unwrap();
    let reopened = app.open_commit(&main, &root).unwrap();
    assert_eq!(reopened.progress.unwrap().reviewed_files, [0]);
}

#[test]
fn shallow_commit_reviews_report_the_missing_parent() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "First"]);
    git(&main, &["commit", "--allow-empty", "-m", "Second"]);
    git(
        temp.path(),
        &["clone", "--no-local", "--depth", "1", "project", "shallow"],
    );

    let shallow = temp.path().join("shallow");
    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&shallow).unwrap();
    let error = app.open_commit(&shallow, "HEAD").err().unwrap();
    assert!(error.contains("first parent is unavailable"));
}

#[test]
fn a_linked_worktree_reports_its_own_external_head_changes() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    git(&main, &["worktree", "add", "-b", "linked", "../linked"]);
    let linked = temp.path().join("linked").canonicalize().unwrap();
    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&main).unwrap();

    let main_head = app.worktree_head_watch_path(&main).unwrap();
    let linked_head = app.worktree_head_watch_path(&linked).unwrap();
    assert_ne!(linked_head, main_head);
    assert!(linked_head.is_file());

    let tip = git(&linked, &["rev-parse", "HEAD"]);
    assert!(app.refresh_worktree_head(&linked, Some("refs/heads/linked"), Some(&tip)).unwrap().is_none());

    git(&linked, &["switch", "-c", "topic"]);
    let revisions = app
        .refresh_worktree_head(&linked, Some("refs/heads/linked"), Some(&tip))
        .unwrap()
        .unwrap();
    assert_eq!(revisions.current_branch.as_deref(), Some("refs/heads/topic"));
    assert_eq!(revisions.head_commit.as_deref(), Some(tip.as_str()));
    assert!(revisions.branches.iter().any(|branch| branch == "topic"));
    assert!(app.refresh_worktree_head(&main, Some("refs/heads/main"), Some(&tip)).unwrap().is_none());

    git(&linked, &["switch", "--detach", "HEAD"]);
    let detached = app
        .refresh_worktree_head(&linked, Some("refs/heads/topic"), Some(&tip))
        .unwrap()
        .unwrap();
    assert!(detached.current_branch.is_none());
    assert_eq!(detached.head_commit.as_deref(), Some(tip.as_str()));
}

#[test]
fn checkout_switches_only_to_local_branches_and_reports_detached_head() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    git(&checkout, &["commit", "--allow-empty", "-m", "Initial"]);
    git(&checkout, &["branch", "topic"]);
    git(&checkout, &["switch", "--detach", "HEAD"]);

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&checkout).unwrap();
    let revisions = app.open_worktree(&checkout).unwrap();
    assert_eq!(revisions.current_branch, None);
    assert_eq!(revisions.upstream_behind, 0);
    assert_eq!(revisions.head_commit.unwrap(), git(&checkout, &["rev-parse", "HEAD"]));
    assert!(app.pull_revisions(&checkout, false).is_err());
    assert!(app.switch_branch(&checkout, "HEAD").is_err());
    let revisions = app.switch_branch(&checkout, "refs/heads/topic").unwrap();
    assert_eq!(revisions.current_branch.as_deref(), Some("refs/heads/topic"));
}

#[test]
fn pull_updates_the_current_branch_and_can_rebase_local_commits() {
    let temp = tempfile::tempdir().unwrap();
    let upstream = init_project(temp.path());
    git(&upstream, &["commit", "--allow-empty", "-m", "Initial"]);
    git(temp.path(), &["clone", "project", "checkout"]);
    let checkout = temp.path().join("checkout");
    configure_user(&checkout);
    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&checkout).unwrap();

    git(&upstream, &["commit", "--allow-empty", "-m", "Upstream"]);
    let tip = git(&upstream, &["rev-parse", "HEAD"]);
    assert_eq!(app.open_worktree(&checkout).unwrap().upstream_behind, 0);
    assert_eq!(
        app.fetch_background_revisions(&checkout).unwrap().upstream_behind,
        1
    );
    let pulled = app.pull_revisions(&checkout, false).unwrap();
    assert_eq!(pulled.head_commit.as_deref(), Some(tip.as_str()));
    assert_eq!(pulled.upstream_behind, 0);

    fs::write(checkout.join("local.txt"), "local\n").unwrap();
    git(&checkout, &["add", "local.txt"]);
    git(&checkout, &["commit", "-m", "Local change"]);
    assert_eq!(app.open_worktree(&checkout).unwrap().upstream_behind, 0);
    git(&upstream, &["commit", "--allow-empty", "-m", "New upstream"]);
    git(&upstream, &["commit", "--allow-empty", "-m", "Another upstream commit"]);
    assert_eq!(app.fetch_revisions(&checkout).unwrap().upstream_behind, 2);
    let tip = git(&upstream, &["rev-parse", "HEAD"]);
    let rebased = app.pull_revisions(&checkout, true).unwrap();
    assert_eq!(rebased.current_branch.as_deref(), Some("refs/heads/main"));
    assert_eq!(git(&checkout, &["rev-parse", "HEAD^"]), tip);
    assert_eq!(git(&checkout, &["log", "-1", "--format=%s"]), "Local change");
}

#[test]
fn pull_preserves_ignored_files_and_local_tags() {
    let temp = tempfile::tempdir().unwrap();
    let upstream = init_project(temp.path());
    fs::write(upstream.join(".gitignore"), "local.txt\n").unwrap();
    git(&upstream, &["add", ".gitignore"]);
    git(&upstream, &["commit", "-m", "Ignore local file"]);

    git(temp.path(), &["clone", "project", "checkout"]);
    let checkout = temp.path().join("checkout");
    git(&checkout, &["tag", "local-only"]);
    git(&checkout, &["config", "fetch.prune", "true"]);
    git(&checkout, &["config", "fetch.pruneTags", "true"]);
    fs::write(checkout.join("local.txt"), "keep me\n").unwrap();
    fs::write(upstream.join("local.txt"), "now tracked\n").unwrap();
    git(&upstream, &["add", "-f", "local.txt"]);
    git(&upstream, &["commit", "-m", "Track local file"]);

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&checkout).unwrap();
    git(&checkout, &["config", "gpg.ssh.defaultKeyCommand", "unused"]);
    let Err(error) = app.pull_revisions(&checkout, false) else {
        panic!("repository-local signing command must be rejected");
    };
    assert!(error.contains("repository-local Git command overrides"), "{error}");
    git(&checkout, &["config", "--unset", "gpg.ssh.defaultKeyCommand"]);
    for rebase in [false, true] {
        assert!(app.pull_revisions(&checkout, rebase).is_err());
        assert_eq!(fs::read_to_string(checkout.join("local.txt")).unwrap(), "keep me\n");
        assert_eq!(git(&checkout, &["tag", "--list"]), "local-only");
    }
}

#[test]
fn checking_out_a_remote_branch_creates_or_reuses_a_local_tracker() {
    let temp = tempfile::tempdir().unwrap();
    let upstream = init_project(temp.path());
    git(&upstream, &["commit", "--allow-empty", "-m", "Initial"]);
    git(&upstream, &["branch", "topic"]);
    git(temp.path(), &["clone", "project", "checkout"]);
    let checkout = temp.path().join("checkout");
    git(&checkout, &["branch", "topic"]);

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&checkout).unwrap();
    let reference = "refs/remotes/origin/topic";
    for _ in 0..2 {
        let revisions = app.switch_branch(&checkout, reference).unwrap();
        assert_eq!(revisions.current_branch.as_deref(), Some("refs/heads/origin/topic"));
        assert_eq!(git(&checkout, &["rev-parse", "--symbolic-full-name", "@{upstream}"]), reference);
        app.switch_branch(&checkout, "refs/heads/main").unwrap();
    }
    assert!(app.switch_branch(&checkout, "refs/remotes/origin/HEAD").is_err());
}

#[test]
fn pull_rebase_preserves_the_fork_point_after_upstream_is_rewritten() {
    let temp = tempfile::tempdir().unwrap();
    let upstream = init_project(temp.path());
    git(&upstream, &["commit", "--allow-empty", "-m", "Initial"]);
    fs::write(upstream.join("removed.txt"), "old upstream\n").unwrap();
    git(&upstream, &["add", "removed.txt"]);
    git(&upstream, &["commit", "-m", "Old upstream"]);
    git(temp.path(), &["clone", "project", "checkout"]);
    let checkout = temp.path().join("checkout");
    configure_user(&checkout);
    fs::write(checkout.join("local.txt"), "local\n").unwrap();
    git(&checkout, &["add", "local.txt"]);
    git(&checkout, &["commit", "-m", "Local"]);
    git(&upstream, &["reset", "--hard", "HEAD^"]);
    git(&upstream, &["commit", "--allow-empty", "-m", "New upstream"]);

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&checkout).unwrap();
    app.pull_revisions(&checkout, true).unwrap();
    assert!(!checkout.join("removed.txt").exists());
    assert!(checkout.join("local.txt").exists());
    assert_eq!(git(&checkout, &["rev-parse", "HEAD^"]), git(&upstream, &["rev-parse", "HEAD"]));
}

#[test]
fn pull_rebase_preserves_ignored_nested_repositories() {
    let temp = tempfile::tempdir().unwrap();
    let upstream = init_project(temp.path());
    fs::write(upstream.join(".gitignore"), "nested/\n").unwrap();
    git(&upstream, &["add", ".gitignore"]);
    git(&upstream, &["commit", "-m", "Ignore nested repository"]);
    git(temp.path(), &["clone", "project", "checkout"]);
    let checkout = temp.path().join("checkout");
    let nested = checkout.join("nested");
    fs::create_dir(&nested).unwrap();
    git(&nested, &["init"]);
    fs::write(nested.join("notes.txt"), "local\n").unwrap();

    fs::create_dir(upstream.join("nested")).unwrap();
    fs::write(upstream.join("nested/notes.txt"), "upstream\n").unwrap();
    git(&upstream, &["add", "-f", "nested/notes.txt"]);
    git(&upstream, &["commit", "-m", "Track notes"]);

    let app = Application::new(temp.path().join("reviews.sqlite3"));
    app.register_project(&checkout).unwrap();
    let Err(error) = app.pull_revisions(&checkout, true) else {
        panic!("rebase must preserve ignored nested repositories");
    };
    assert!(error.contains("would overwrite ignored files"), "{error}");
    assert_eq!(fs::read_to_string(nested.join("notes.txt")).unwrap(), "local\n");
}

#[test]
fn git_fetch_intervals_persist_global_and_project_disable_independently() {
    let temp = tempfile::tempdir().unwrap();
    let database = temp.path().join("reviews.sqlite3");
    let main = init_project(temp.path());
    let app = Application::new(database.clone());
    let project = app.register_project(&main).unwrap().project.id;

    assert_eq!(app.git_fetch_settings().unwrap().global_seconds, 60);
    assert!(app.save_git_fetch_interval(Some(project), Some(29), None).is_err());
    assert!(app.save_git_fetch_interval(Some(project + 1), Some(60), None).is_err());
    assert!(app.save_git_fetch_interval(None, None, None).is_err());

    app.save_git_fetch_interval(None, Some(0), None).unwrap();
    app.save_git_fetch_interval(Some(project), Some(30), None).unwrap();
    let app = Application::new(database);
    let settings = app.git_fetch_settings().unwrap();
    assert_eq!(settings.global_seconds, 0);
    assert_eq!(settings.project_seconds.get(&project), Some(&30));

    app.save_git_fetch_interval(Some(project), Some(0), None).unwrap();
    app.save_git_fetch_interval(None, Some(60), None).unwrap();
    assert_eq!(app.git_fetch_settings().unwrap().project_seconds.get(&project), Some(&0));
    let settings = app.save_git_fetch_interval(Some(project), None, None).unwrap();
    assert_eq!(settings.global_seconds, 60);
    assert!(settings.project_seconds.is_empty());
}

#[test]
fn git_fetch_stays_disabled_when_only_the_linked_worktree_is_available() {
    let temp = tempfile::tempdir().unwrap();
    let main = temp.path().join("main");
    fs::create_dir(&main).unwrap();
    git(
        &main,
        &["init", "-b", "main", "--separate-git-dir", "../git-storage"],
    );
    configure_user(&main);
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    git(&main, &["worktree", "add", "-b", "topic", "../linked"]);
    let linked = temp.path().join("linked").canonicalize().unwrap();
    let database = temp.path().join("reviews.sqlite3");
    let app = Application::new(database.clone());
    let id = app.register_project(&main).unwrap().project.id;
    app.save_git_fetch_interval(Some(id), Some(0), None).unwrap();

    let offline = temp.path().join("offline");
    fs::rename(&main, &offline).unwrap();
    let reopened = Application::new(database);
    let project = reopened.list_projects().unwrap().pop().unwrap();
    assert!(project.main_checkout.is_none());
    assert_eq!(project.worktrees[0].path, linked);

    let settings = reopened.git_fetch_settings().unwrap();
    assert_eq!(settings.global_seconds, 60);
    assert_eq!(settings.project_seconds.get(&id), Some(&0));
}

#[test]
fn settings_migrate_once_and_use_manual_json_edits_after_restart() {
    use diffest_core::category_settings::Theme;
    use serde_json::{Value, json};

    let temp = tempfile::tempdir().unwrap();
    let database = temp.path().join("reviews.sqlite3");
    let main = init_project(temp.path());
    let app = Application::new(database.clone());
    let project = app.register_project(&main).unwrap().project.id;
    let global_dir = temp.path().join(".diffest");
    let project_dir = main.join(".diffest");
    fs::create_dir(&global_dir).unwrap();
    fs::create_dir(&project_dir).unwrap();
    fs::write(
        global_dir.join("settings.json"),
        json!({
            "theme": "dark",
            "gitFetchIntervalSeconds": 90,
            "defaultDiffLayout": "split",
            "fileSidebarLayout": "flat",
            "customKey": true,
        }).to_string(),
    ).unwrap();
    fs::write(
        project_dir.join("settings.json"),
        r#"{"categoryRules":[{"glob":"*.rs","category":"Rust","subcategory":null}]}"#,
    ).unwrap();
    let legacy = rusqlite::Connection::open(&database).unwrap();
    for (scope, days, seconds) in [(0, 12, 60), (project, 21, 0)] {
        legacy.execute("INSERT INTO review_retention VALUES (?1, ?2)", rusqlite::params![scope, days]).unwrap();
        legacy.execute("INSERT INTO git_fetch_intervals VALUES (?1, ?2)", rusqlite::params![scope, seconds]).unwrap();
    }
    drop(legacy);

    let read_json = |path: &Path| -> Value {
        serde_json::from_slice(&fs::read(path.join("settings.json")).unwrap()).unwrap()
    };
    let settings = app.read_settings(Some(&main), &["file.rs".into()]).unwrap();
    assert_eq!(settings.theme, Theme::Dark);
    assert_eq!(settings.categories[0].category, "Rust");
    assert_eq!(read_json(&global_dir), json!({
        "theme": "dark",
        "gitFetchIntervalSeconds": 90,
        "reviewInactivityDays": 12,
        "defaultDiffLayout": "split",
        "fileSidebarLayout": "flat",
        "customKey": true,
    }));
    assert_eq!(read_json(&project_dir)["gitFetchIntervalSeconds"], 0);
    assert_eq!(read_json(&project_dir)["reviewInactivityDays"], 21);
    assert_eq!(app.git_fetch_settings().unwrap().project_seconds.get(&project), Some(&0));
    assert_eq!(app.review_retention(Some(&main)).unwrap().days, 21);

    let stale_version = settings.global.version.as_deref().unwrap();
    let updated = json!({
        "theme": "light",
        "gitFetchIntervalSeconds": 180,
        "reviewInactivityDays": 15,
        "customKey": "manual"
    });
    fs::write(global_dir.join("settings.json"), updated.to_string()).unwrap();
    assert!(app.settings().save_theme(stale_version, Theme::System).unwrap_err().contains("changed on disk"));
    let version = settings.project.unwrap().version.unwrap();
    app.save_git_fetch_interval(Some(project), None, Some(&version)).unwrap();
    let version = app.read_settings(Some(&main), &[]).unwrap().project.unwrap().version.unwrap();
    app.save_review_retention(Some(&main), None, Some(&version)).unwrap();
    drop(app);

    let reopened = Application::new(database);
    let settings = reopened.read_settings(Some(&main), &[]).unwrap();
    assert_eq!(settings.theme, Theme::Light);
    assert_eq!(reopened.git_fetch_settings().unwrap().global_seconds, 180);
    assert!(reopened.git_fetch_settings().unwrap().project_seconds.is_empty());
    assert_eq!(reopened.review_retention(Some(&main)).unwrap().days, 15);
    assert_eq!(read_json(&global_dir), updated);
    let version = settings.global.version.unwrap();
    reopened.settings().save_theme(&version, Theme::System).unwrap();
    assert_eq!(read_json(&global_dir)["theme"], "system");
    assert_eq!(read_json(&global_dir)["customKey"], "manual");
}

#[test]
fn pull_comparison_recovers_omissions_only_when_the_pr_matches() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    fs::write(checkout.join("notes.txt"), "old\n").unwrap();
    fs::write(checkout.join("removed.txt"), "deleted\n").unwrap();
    fs::write(checkout.join("old.png"), b"\x89PNG\0").unwrap();
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "Shared baseline"]);
    let base = git(&checkout, &["rev-parse", "HEAD"]);
    fs::write(checkout.join("notes.txt"), "new\nmore\n").unwrap();
    git(&checkout, &["rm", "removed.txt"]);
    git(&checkout, &["mv", "old.png", "new.png"]);
    git(&checkout, &["commit", "-am", "Edit and delete"]);
    let head = git(&checkout, &["rev-parse", "HEAD"]);
    let app = register_pull_checkout(temp.path(), &checkout, "origin");
    let comparison = app
        .prepare_pull_comparison(
            &checkout,
            "acme/widgets",
            [&base, &head],
            None,
            PullRead::Open {
                fetch: Some(42),
                commits: 1,
            },
        )
        .unwrap();
    let mut files = vec![diffest_core::PullFile {
        unavailable: false,
        pages: None,
        path: "notes.txt".into(),
        previous_path: None,
        status: 'M',
        additions: 2,
        deletions: 1,
        patch: "@@ -1 +1,2 @@\n-wrong baseline\n+new".into(),
    }];
    assert!(comparison.recover_files(&mut files, 3).is_err());
    assert_eq!(files.len(), 1);
    files[0].patch = "@@ -1 +1,2 @@\n-old\n+new".into();
    comparison.recover_files(&mut files, 3).unwrap();
    assert!(files[0].patch.contains("-old\n+new\n+more"));
    let image = files.iter().find(|file| file.path == "new.png").unwrap();
    assert_eq!(image.previous_path.as_deref(), Some("old.png"));
    assert!(
        image.patch.is_empty(),
        "A pure rename must keep its preview"
    );
    let removed = files
        .iter()
        .find(|file| file.path == "removed.txt")
        .unwrap();
    assert_eq!(removed.status, 'D');
    assert_eq!(removed.deletions, 1);
    let details = comparison
        .file_versions("removed.txt", None, 'D', FileRead::DiffText)
        .unwrap();
    assert_eq!(details.before.unwrap().text.as_deref(), Some("deleted\n"));
    assert!(details.after.is_none());
}

#[test]
fn pull_recovery_checks_every_returned_page_before_replacing_a_truncated_patch() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    fs::write(checkout.join("notes.txt"), "old\n").unwrap();
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "Shared baseline"]);
    let base = git(&checkout, &["rev-parse", "HEAD"]);
    fs::write(checkout.join("notes.txt"), "new\n".repeat(1200)).unwrap();
    git(&checkout, &["commit", "-am", "Multiple patch pages"]);
    let head = git(&checkout, &["rev-parse", "HEAD"]);
    let app = register_pull_checkout(temp.path(), &checkout, "origin");
    let comparison = app
        .prepare_pull_comparison(
            &checkout,
            "acme/widgets",
            [&base, &head],
            Some(&base),
            PullRead::Open {
                fetch: None,
                commits: 1,
            },
        )
        .unwrap();
    let prefix = format!("@@ -1 +1,1200 @@\n-old\n{}", "+new\n".repeat(900));
    let partial = |last: &str| {
        let text = format!("{prefix}+{last}");
        let (patch, pages) = diffest_core::PatchStore::default()
            .index(text.as_bytes())
            .unwrap();
        assert!(pages.as_ref().unwrap().rows.len() > 1);
        vec![diffest_core::PullFile {
            unavailable: false,
            path: "notes.txt".into(),
            previous_path: None,
            status: 'M',
            additions: 1200,
            deletions: 1,
            patch,
            pages,
        }]
    };
    let mut different = partial("unexpected");
    assert!(comparison.recover_files(&mut different, 1).is_err());
    assert!(different[0].needs_patch());
    let mut matching = partial("new");
    comparison.recover_files(&mut matching, 1).unwrap();
    assert!(!matching[0].needs_patch());
    assert_eq!(matching[0].pages.as_ref().unwrap().added, 1200);
}

#[cfg(unix)]
#[test]
fn fetches_a_fork_head_from_the_linked_upstream_without_following_a_moved_pr_ref() {
    use std::{env, os::unix::fs::PermissionsExt};

    const FIXTURE: &str = "DIFFEST_TEST_PULL_UPSTREAM";
    let Some(root) = env::var_os(FIXTURE) else {
        // Keep the mock SSH transport private to this process.
        let temp = tempfile::tempdir().unwrap();
        let ssh = temp.path().join("ssh");
        fs::write(&ssh, r#"#!/bin/sh
case "$*" in
    *"git-upload-pack 'acme/widgets.git'") exec git upload-pack "$DIFFEST_TEST_PULL_UPSTREAM/project" ;;
    *) exit 1 ;;
esac
"#).unwrap();
        fs::set_permissions(&ssh, fs::Permissions::from_mode(0o700)).unwrap();
        let output = Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "fetches_a_fork_head_from_the_linked_upstream_without_following_a_moved_pr_ref",
                "--nocapture",
            ])
            .env(FIXTURE, temp.path())
            .env("GIT_SSH", ssh)
            .env_remove("GIT_SSH_COMMAND")
            .output()
            .unwrap();
        assert!(
            output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    };
    let root = PathBuf::from(root);
    let upstream = init_project(&root);
    fs::write(upstream.join("notes.txt"), "shared\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Shared baseline"]);
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    git(&root, &["clone", "--no-local", "project", "fork"]);
    let checkout = root.join("fork");
    git(
        &checkout,
        &[
            "remote",
            "set-url",
            "origin",
            "git@github.com:fork/widgets.git",
        ],
    );
    git(
        &checkout,
        &[
            "remote",
            "add",
            "upstream",
            "git@github.com:acme/widgets.git",
        ],
    );
    git(&checkout, &["switch", "-c", "local-work"]);
    fs::write(checkout.join("notes.txt"), "draft\n").unwrap();
    git(&checkout, &["add", "."]);
    fs::write(checkout.join("notes.txt"), "unfinished\n").unwrap();
    fs::write(checkout.join(".git/FETCH_HEAD"), "preserve\n").unwrap();
    let refs = git(&checkout, &["show-ref"]);

    git(&upstream, &["switch", "--detach"]);
    fs::write(upstream.join("notes.txt"), "from fork\n").unwrap();
    git(&upstream, &["commit", "-am", "Contributor head"]);
    let head = git(&upstream, &["rev-parse", "HEAD"]);
    git(&upstream, &["update-ref", "refs/pull/42/head", &head]);
    git(&upstream, &["switch", "main"]);
    let app = Application::new(root.join("diffest.sqlite3"));
    app.register_project(&checkout).unwrap();
    let open = |sha: &str, fetch| {
        app.prepare_pull_comparison(
            &checkout,
            "acme/widgets",
            [&base, sha],
            Some(&base),
            PullRead::Open { fetch, commits: 1 },
        )
    };
    let missing = "1111111111111111111111111111111111111111";
    assert!(open(&head, None).is_err());
    assert!(open(missing, Some(42)).is_err());
    let comparison = open(&head, Some(42)).unwrap();
    assert!(comparison.has_fetched_objects());
    assert!(comparison.matches(Some(&checkout), "acme/widgets", Some(&base), &head));
    assert!(!comparison.matches(Some(&checkout), "fork/widgets", Some(&base), &head));
    assert!(!comparison.matches(Some(&checkout), "acme/widgets", Some(&base), missing));
    let versions = comparison
        .file_versions("notes.txt", None, 'M', FileRead::DiffText)
        .unwrap();
    assert_eq!(versions.after.unwrap().text.as_deref(), Some("from fork\n"));
    drop(comparison);
    assert!(
        open(&head, None).is_err(),
        "The fetch must stay out of the checkout"
    );
    assert_eq!(git(&checkout, &["branch", "--show-current"]), "local-work");
    assert_eq!(git(&checkout, &["show-ref"]), refs);
    assert_eq!(git(&checkout, &["show", ":notes.txt"]), "draft");
    assert_eq!(
        fs::read_to_string(checkout.join("notes.txt")).unwrap(),
        "unfinished\n"
    );
    assert_eq!(
        fs::read_to_string(checkout.join(".git/FETCH_HEAD")).unwrap(),
        "preserve\n"
    );
}

#[test]
fn an_omitted_pull_patch_can_be_rebuilt_from_the_pinned_file_versions() {
    let pair = diffest_core::PullFilePair::new().unwrap();
    fs::write(pair.before(), "original\n").unwrap();
    fs::write(pair.after(), "change\n".repeat(200_000)).unwrap();
    let mut store = diffest_core::PatchStore::default();
    let mut automatic = 128;
    assert!(store.compare_pair(&pair, &mut automatic).is_err());
    assert_eq!(automatic, 0);
    let mut requested = u64::MAX;
    let (_, pages) = store.compare_pair(&pair, &mut requested).unwrap();
    assert!(requested < u64::MAX - 1_000_000);
    let pages = pages.unwrap();
    assert_eq!((pages.added, pages.removed), (200_000, 1));
    assert!(pages.read(0).unwrap().text.contains("-original\n"));
    assert!(
        pages
            .read(pages.rows.len() - 1)
            .unwrap()
            .text
            .ends_with("+change\n")
    );
}

#[test]
fn patch_pages_keep_long_unicode_lines_and_the_following_file_intact() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    let mut text = "🍎".repeat(900_000);
    text.push_str("\nlast row\n");
    fs::write(main.join("giant.txt"), text).unwrap();
    fs::write(main.join("next"), "next file\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Single long line"]);
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let comparison = app
        .compare_revisions(&main, "HEAD^", "HEAD", ComparisonMode::Between)
        .unwrap();
    assert_eq!(comparison.files.len(), 2);
    assert!(comparison.files[1].patch.contains("+next file"));
    let pages = comparison.files[0].pages.as_ref().unwrap();
    assert_eq!(pages.added, 2);
    let summary = serde_json::to_value(pages).unwrap();
    assert_eq!(summary["longLines"][0]["number"], 1);
    assert_eq!(summary["longLines"][0]["start"], 1);
    assert_eq!(summary["longLines"][0]["count"], pages.rows.len() - 2);
    let mut text = String::new();
    for index in 0..pages.rows.len() {
        let page = pages.read(index).unwrap();
        assert!(page.text.len() < 70_000);
        text.push_str(&page.text);
    }
    assert!(text == git(&main, &["diff", "HEAD^", "HEAD", "--", "giant.txt"]) + "\n");
}

#[test]
fn moving_an_unchanged_patch_out_of_the_initial_payload_keeps_its_review_mark() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    fs::write(main.join("note"), b"caf\xe9 ".repeat(12_000)).unwrap();
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let patches = app.open_worktree_review(&main).unwrap();
    app.set_worktree_patch_reviewed(&main, &patches[0].fingerprint, true)
        .unwrap();
    for i in 0..12 {
        fs::write(main.join(format!("earlier-{i}")), "a".repeat(59_000)).unwrap();
    }
    let patches = app.open_worktree_review(&main).unwrap();
    assert!(patches.last().unwrap().file.pages.is_some());
    assert!(patches.last().unwrap().reviewed);
}

#[test]
fn commit_discovery_exposes_paths_before_loading_patches() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::write(main.join("first"), "changed\n").unwrap();
    fs::write(main.join("second"), "another\n").unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Two files"]);
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    app.register_project(&main).unwrap();
    let mut paths = Vec::new();
    let session = app
        .open_commit_with_paths(&main, "HEAD", |files| {
            paths = files;
        })
        .unwrap();
    assert_eq!(paths, ["first", "second"]);
    assert!(session.comparison.files[0].patch.contains("+changed"));
}

#[test]
fn an_inline_review_matches_the_same_patch_after_paging() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    fs::write(main.join("file.txt"), b"caf\xe9\n".repeat(1_000)).unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "New file"]);
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    app.register_project(&main).unwrap();
    let mut comparison = app.open_commit(&main, "HEAD").unwrap().comparison;
    let pages = comparison.files[0].pages.take().unwrap();
    comparison.files[0].patch = (0..pages.rows.len())
        .map(|page| pages.read(page).unwrap().text)
        .collect();
    let id = app.save_commit_review(&main, &comparison).unwrap();
    let paged = app.open_commit(&main, "HEAD").unwrap().comparison;
    let matched = app.find_commit_review(&main, &paged).unwrap().unwrap();
    assert_eq!(matched.summary.id, id);
}

#[test]
fn comparison_marks_survive_paging_latin1_but_clear_on_a_byte_change() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial"]);
    git(&main, &["switch", "-c", "topic"]);
    fs::write(main.join("note.txt"), b"caf\xe9 ".repeat(10_000)).unwrap();
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Latin-1 note"]);
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    app.register_project(&main).unwrap();
    let open = |refresh| {
        app.open_comparison(&main, "main", "topic", ComparisonMode::Between, refresh)
            .unwrap()
    };
    let initial = open(false);
    assert!(initial.comparison.files[0].pages.is_none());
    app.start_comparison_review(&main, &initial.selection, &initial.comparison, None, 0)
        .unwrap();
    for i in 0..9 {
        fs::write(main.join(format!("earlier-{i}")), "a".repeat(56_000)).unwrap();
    }
    git(&main, &["add", "."]);
    git(&main, &["commit", "-m", "Earlier files"]);
    let refreshed = open(true);
    assert_eq!(refreshed.comparison.files[9].path, "note.txt");
    assert!(refreshed.comparison.files[9].pages.is_some());
    assert_eq!(refreshed.progress.unwrap().reviewed_files, [9]);

    // Both accents display as the replacement character, but Git's index line changes.
    fs::write(main.join("note.txt"), b"caf\xe8 ".repeat(10_000)).unwrap();
    git(&main, &["commit", "-am", "Change accent"]);
    assert!(open(true).progress.is_none());
}

#[cfg(unix)]
fn github_only_fixture(name: &str) -> Option<PathBuf> {
    use std::{env, os::unix::fs::PermissionsExt};

    const FIXTURE: &str = "DIFFEST_TEST_GITHUB_REMOTE";
    if let Some(root) = env::var_os(FIXTURE) {
        let upstream = init_project(Path::new(&root));
        git(&upstream, &["config", "uploadpack.allowFilter", "true"]);
        git(
            &upstream,
            &["config", "uploadpack.allowAnySHA1InWant", "true"],
        );
        return Some(upstream);
    }
    // Only the child uses this transport. Git still negotiates packs with a
    // real upload-pack, including the case where the PR ref has moved.
    let temp = tempfile::tempdir().unwrap();
    let helper = temp.path().join("git-remote-https");
    fs::write(
        &helper,
        r#"#!/bin/sh
set -eu
test "$2" = https://github.com/acme/widgets.git
test "$(git rev-parse --is-bare-repository)" = true
pwd > "$DIFFEST_TEST_GITHUB_REMOTE/review-cache"
read -r request
test "$request" = capabilities
printf 'connect\n\n'
read -r request
test "$request" = 'connect git-upload-pack'
printf '\n'
exec git upload-pack "$DIFFEST_TEST_GITHUB_REMOTE/project"
"#,
    )
    .unwrap();
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o700)).unwrap();
    // Enforce the Windows command-line limit for our ASCII fixture paths.
    let wrapper = temp.path().join("git");
    fs::write(
        &wrapper,
        r#"#!/bin/sh
args="$*"
if [ "${#args}" -ge 32767 ]; then
    echo "Git command exceeds Windows command-line limit" >&2
    exit 1
fi
PATH="$DIFFEST_TEST_PATH"
exec git "$@"
"#,
    )
    .unwrap();
    fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o700)).unwrap();
    let output = Command::new(env::current_exe().unwrap())
        .args(["--exact", name, "--nocapture"])
        .env(FIXTURE, temp.path())
        .env("DIFFEST_TEST_PATH", env::var_os("PATH").unwrap())
        .env("PATH", temp.path())
        .env("GIT_EXEC_PATH", temp.path())
        .output()
        .unwrap();
    assert!(
        output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    None
}

#[cfg(unix)]
#[test]
fn github_only_review_retains_the_exact_blobs_across_a_force_push() {
    let Some(upstream) =
        github_only_fixture("github_only_review_retains_the_exact_blobs_across_a_force_push")
    else {
        return;
    };
    fs::write(upstream.join("notes.txt"), "shared\nold\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Shared baseline"]);
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    let push = |line: &str| {
        git(&upstream, &["switch", "--detach", &base]);
        fs::write(upstream.join("notes.txt"), format!("shared\n{line}\n")).unwrap();
        git(&upstream, &["commit", "-am", line]);
        let sha = git(&upstream, &["rev-parse", "HEAD"]);
        git(&upstream, &["update-ref", "refs/pull/42/head", &sha]);
        sha
    };
    let open = |head: &str| {
        diffest_core::PullComparison::fetch(
            "acme/widgets",
            42,
            [&base, head],
            Some(&base),
            1,
            None,
            diffest_core::PullBlobs::Requested,
            |_| {},
        )
    };
    let head = push("first");
    let original = open(&head).unwrap();
    let mut files = vec![diffest_core::PullFile {
        path: "notes.txt".into(),
        previous_path: None,
        status: 'M',
        additions: 1,
        deletions: 1,
        patch: "@@ -1,2 +1,2 @@\n shared\n-old\n+fir".into(),
        pages: None,
        unavailable: false,
    }];
    original.recover_files(&mut files, 1).unwrap();
    assert!(
        files[0].patch.ends_with("+first\n"),
        "even the last changed line can be truncated"
    );
    let next = push("second");
    git(&upstream, &["reflog", "expire", "--expire=now", "--all"]);
    git(&upstream, &["gc", "--prune=now"]);
    assert!(open(&head).is_err(), "never substitute the new PR ref");
    let refreshed = open(&next).unwrap();
    for (comparison, expected) in [
        (original, "shared\nfirst\n"),
        (refreshed, "shared\nsecond\n"),
    ] {
        let details = comparison
            .file_versions("notes.txt", None, 'M', FileRead::DiffText)
            .unwrap();
        assert_eq!(
            details.before.unwrap().text.as_deref(),
            Some("shared\nold\n")
        );
        assert_eq!(details.after.unwrap().text.as_deref(), Some(expected));
    }
}

#[cfg(unix)]
#[test]
fn github_only_recovers_a_large_review_from_changed_blobs_and_gitlinks() {
    let Some(upstream) =
        github_only_fixture("github_only_recovers_a_large_review_from_changed_blobs_and_gitlinks")
    else {
        return;
    };
    fs::write(upstream.join("unchanged"), "not part of this review").unwrap();
    fs::write(upstream.join("old.png"), b"\x89PNG\0").unwrap();
    fs::write(upstream.join("link"), "original\n").unwrap();
    fs::write(upstream.join("gone"), "removed\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Shared baseline"]);
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    git(&upstream, &["mv", "old.png", "new.png"]);
    git(&upstream, &["rm", "gone"]);
    fs::write(upstream.join("data.bin"), b"\0binary").unwrap();
    fs::write(
        upstream.join("image.jpg"),
        format!(
            "version https://git-lfs.github.com/spec/v1\noid sha256:{}\nsize 4200\n",
            "a".repeat(64)
        ),
    )
    .unwrap();
    std::os::unix::fs::symlink("unchanged", upstream.join("symlink")).unwrap();
    fs::rename(upstream.join("symlink"), upstream.join("link")).unwrap();
    for index in 0..3_000 {
        fs::write(
            upstream.join(format!("z-{index}")),
            format!("line {index}\n"),
        )
        .unwrap();
    }
    let line = "x".repeat(1024);
    for name in ["big", "bigger"] {
        fs::write(
            upstream.join(name),
            format!("{}end of {name}\n", format!("{line}\n").repeat(8192)),
        )
        .unwrap();
    }
    git(&upstream, &["add", "."]);
    let gitlink = "1234567890abcdef1234567890abcdef12345678";
    git(
        &upstream,
        &[
            "update-index",
            "--add",
            "--cacheinfo",
            "160000",
            gitlink,
            "module",
        ],
    );
    git(&upstream, &["commit", "-m", "Large mixed diff"]);
    let head = git(&upstream, &["rev-parse", "HEAD"]);
    let mut paths = Vec::new();
    let comparison = diffest_core::PullComparison::fetch(
        "acme/widgets",
        42,
        [&base, &head],
        None,
        1,
        None,
        diffest_core::PullBlobs::Requested,
        |entries| paths = entries,
    )
    .unwrap();
    assert_eq!(paths.len(), 3008);
    assert!(paths.iter().any(|file| file.path == "z-2999"));
    assert!(
        paths
            .iter()
            .any(|file| file.path == "new.png" && file.previous_path.as_deref() == Some("old.png"))
    );
    let mut files = vec![diffest_core::PullFile {
        unavailable: false,
        path: "big".into(),
        previous_path: None,
        status: 'A',
        additions: 8193,
        deletions: 0,
        patch: format!("@@ -0,0 +1,8193 @@\n+{line}"),
        pages: None,
    }];
    comparison.recover_files(&mut files, 3008).unwrap();
    assert_eq!(files.len(), 3008);
    let file = |name| files.iter().find(|file| file.path == name).unwrap();
    for name in ["big", "bigger"] {
        let pages = file(name).pages.as_ref().unwrap();
        assert_eq!(pages.added, 8193);
        assert!(
            pages
                .read(pages.rows.len() - 1)
                .unwrap()
                .text
                .ends_with(&format!("+end of {name}\n"))
        );
    }
    assert!(file("z-2999").patch.contains("+line 2999"));
    assert_eq!(file("link").status, 'T');
    assert_eq!((file("link").additions, file("link").deletions), (1, 1));
    assert!(file("data.bin").patch.contains("Binary files"));
    assert!(file("image.jpg").patch.contains("+oid sha256:"));
    assert_eq!(file("new.png").previous_path.as_deref(), Some("old.png"));
    assert!(file("gone").patch.contains("-removed"));
    assert!(
        file("module")
            .patch
            .contains(&format!("+Subproject commit {gitlink}"))
    );
    assert!(
        comparison
            .file_versions("unchanged", None, 'M', FileRead::DiffText)
            .is_err(),
        "the review should not download unrelated files"
    );
}

#[cfg(unix)]
#[test]
fn github_only_recovers_other_files_when_one_blob_is_unavailable() {
    let Some(upstream) =
        github_only_fixture("github_only_recovers_other_files_when_one_blob_is_unavailable")
    else {
        return;
    };
    fs::write(upstream.join("old.txt"), "shared original line\nold\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Shared baseline"]);
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    git(&upstream, &["mv", "old.txt", "new.txt"]);
    fs::write(upstream.join("new.txt"), "shared original line\nfirst\n").unwrap();
    fs::write(upstream.join("available.txt"), "all the lines\n").unwrap();
    fs::write(upstream.join("missing.txt"), "unavailable\n").unwrap();
    git(&upstream, &["add", "."]);
    git(
        &upstream,
        &["commit", "-m", "Two additions and an edited rename"],
    );
    let head = git(&upstream, &["rev-parse", "HEAD"]);
    for spec in ["HEAD:missing.txt", "HEAD:new.txt"] {
        let blob = git(&upstream, &["rev-parse", spec]);
        let objects = upstream.join(".git/objects");
        fs::remove_file(objects.join(&blob[..2]).join(&blob[2..])).unwrap();
    }

    let comparison = diffest_core::PullComparison::fetch(
        "acme/widgets",
        42,
        [&base, &head],
        Some(&base),
        1,
        None,
        diffest_core::PullBlobs::Requested,
        |_| {},
    )
    .unwrap();
    let mut files = vec![diffest_core::PullFile {
        path: "new.txt".into(),
        previous_path: Some("old.txt".into()),
        status: 'R',
        additions: 1,
        deletions: 1,
        patch: "@@ -1,2 +1,2 @@\n shared original line\n-old\n+fir".into(),
        pages: None,
        unavailable: false,
    }];
    comparison.recover_files(&mut files, 3).unwrap();
    assert_eq!(files.len(), 3);
    assert_eq!(files[0].previous_path.as_deref(), Some("old.txt"));
    assert!(files[0].needs_patch());
    assert!(files[0].patch.ends_with("+fir"));
    let pair = diffest_core::PullFilePair::new().unwrap();
    fs::write(pair.before(), "shared original line\nold\n").unwrap();
    fs::write(pair.after(), "shared original line\nfirst\n").unwrap();
    let mut remaining = 1_000;
    files[0].recover_patch(
        &pair,
        Some(&comparison),
        &mut diffest_core::PatchStore::default(),
        &mut remaining,
    );
    assert!(!files[0].needs_patch());
    let good = files
        .iter()
        .find(|file| file.path == "available.txt")
        .unwrap();
    assert!(good.patch.contains("+all the lines"));
    let missing = files
        .iter()
        .find(|file| file.path == "missing.txt")
        .unwrap();
    assert!(missing.needs_patch());
}

#[cfg(unix)]
fn github_trees(
    upstream: &Path,
    revisions: [&str; 2],
    sizes: &std::collections::HashMap<String, u64>,
) -> [Vec<diffest_core::PullTreeEntry>; 2] {
    revisions.map(|revision| {
        let listing = git(upstream, &["ls-tree", "-r", "-t", "-z", revision]);
        listing
            .split_terminator('\0')
            .map(|record| {
                let (header, path) = record.split_once('\t').unwrap();
                let mut fields = header.split_whitespace();
                let mode = fields.next().unwrap();
                let sha = fields.last().unwrap();
                diffest_core::PullTreeEntry {
                    path: path.into(),
                    mode: mode.into(),
                    sha: sha.into(),
                    size: sizes.get(sha).copied(),
                }
            })
            .collect()
    })
}

#[cfg(unix)]
#[test]
fn github_only_fetches_changed_directories_without_their_unchanged_descendants() {
    let Some(upstream) = github_only_fixture(
        "github_only_fetches_changed_directories_without_their_unchanged_descendants",
    ) else {
        return;
    };
    for i in 0..100 {
        let dir = upstream.join(format!("src/static/{i}/nested"));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("value"), format!("{i}\n")).unwrap();
    }
    fs::write(upstream.join("src/file"), "before\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Shared baseline"]);
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    fs::write(upstream.join("src/file"), "after\n").unwrap();
    git(&upstream, &["commit", "-am", "One change"]);
    let head = git(&upstream, &["rev-parse", "HEAD"]);
    let sizes = std::collections::HashMap::from([
        (git(&upstream, &["rev-parse", "HEAD^:src/file"]), 7),
        (git(&upstream, &["rev-parse", "HEAD:src/file"]), 6),
    ]);
    let comparison = diffest_core::PullComparison::fetch(
        "acme/widgets",
        42,
        [&base, &head],
        Some(&base),
        1,
        None,
        diffest_core::PullBlobs::Automatic {
            trees: &github_trees(&upstream, [&base, &head], &sizes),
            remaining: &mut 100,
            per_file: 50,
        },
        |_| {},
    )
    .unwrap();
    let mut files = Vec::new();
    comparison.recover_files(&mut files, 1).unwrap();
    assert!(files[0].patch.contains("-before\n+after"));
    let details = comparison
        .file_versions("src/file", None, 'M', FileRead::DiffText)
        .unwrap();
    assert_eq!(details.before.unwrap().text.as_deref(), Some("before\n"));
    assert_eq!(details.after.unwrap().text.as_deref(), Some("after\n"));
    let cache = fs::read_to_string(upstream.parent().unwrap().join("review-cache")).unwrap();
    let objects = git(
        Path::new(cache.trim()),
        &[
            "cat-file",
            "--batch-all-objects",
            "--batch-check=%(objecttype)",
        ],
    );
    assert_eq!(objects.lines().filter(|kind| *kind == "tree").count(), 4);

    let mut trees = github_trees(&upstream, [&base, &head], &sizes);
    trees[1].retain(|entry| entry.path != "src/file");
    for baseline in [Some(base.as_str()), None] {
        let result = diffest_core::PullComparison::fetch(
            "acme/widgets",
            42,
            [&base, &head],
            baseline,
            1,
            None,
            diffest_core::PullBlobs::Automatic {
                trees: &trees,
                remaining: &mut 100,
                per_file: 50,
            },
            |_| panic!("An unverified tree must never replace GitHub's files"),
        );
        assert!(result.is_err());
    }
}

#[cfg(unix)]
#[test]
fn github_only_limits_automatic_blobs_before_downloading_or_diffing_them() {
    let Some(upstream) = github_only_fixture(
        "github_only_limits_automatic_blobs_before_downloading_or_diffing_them",
    ) else {
        return;
    };
    fs::write(upstream.join("a.txt"), "a".repeat(4_000)).unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Original"]);
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    fs::write(upstream.join("1.txt"), "d".repeat(8_001)).unwrap();
    fs::write(upstream.join("a.txt"), "b".repeat(4_000)).unwrap();
    fs::copy(upstream.join("a.txt"), upstream.join("copy.txt")).unwrap();
    fs::write(upstream.join("b.txt"), "c".repeat(4_000)).unwrap();
    fs::write(
        upstream.join("compressed.txt"),
        "x".repeat(16 * 1024 * 1024 + 1),
    )
    .unwrap();
    fs::write(upstream.join("unknown.txt"), "missing size").unwrap();
    fs::write(upstream.join("z.txt"), "small\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Mixed sizes"]);
    let head = git(&upstream, &["rev-parse", "HEAD"]);
    let blob = |spec| git(&upstream, &["rev-parse", spec]);
    let sizes = std::collections::HashMap::from([
        (blob("HEAD:1.txt"), 8_001_u64),
        (blob("HEAD^:a.txt"), 4_000),
        (blob("HEAD:a.txt"), 4_000),
        (blob("HEAD:b.txt"), 4_000),
        (blob("HEAD:compressed.txt"), 16 * 1024 * 1024 + 1),
        (blob("HEAD:z.txt"), 6),
    ]);
    let mut remaining = 10_000_u64;
    let mut paths = Vec::new();
    let comparison = diffest_core::PullComparison::fetch(
        "acme/widgets",
        42,
        [&base, &head],
        Some(&base),
        1,
        None,
        diffest_core::PullBlobs::Automatic {
            trees: &github_trees(&upstream, [&base, &head], &sizes),
            remaining: &mut remaining,
            per_file: 8_000,
        },
        |entries| paths = entries,
    )
    .unwrap();
    assert_eq!(paths.len(), 7);
    for path in ["1.txt", "b.txt", "compressed.txt", "unknown.txt"] {
        assert!(
            comparison
                .file_versions(path, None, 'A', FileRead::DiffText)
                .is_err(),
            "{path} should not have been downloaded"
        );
    }
    let mut files = Vec::new();
    comparison.recover_files(&mut files, 7).unwrap();
    let file = |name| files.iter().find(|file| file.path == name).unwrap();
    assert!(file("a.txt").patch.contains("+bbbb"));
    assert!(file("z.txt").patch.contains("+small"));
    assert!(file("1.txt").needs_patch());
    assert!(file("b.txt").needs_patch());
    assert!(
        file("copy.txt").needs_patch(),
        "shared blobs still cost a second diff"
    );
    assert!(file("compressed.txt").needs_patch());
    assert!(file("unknown.txt").needs_patch());
    assert_eq!(remaining, 1_994);
}

#[cfg(unix)]
#[test]
fn github_only_recovers_available_changes_with_thousands_of_deferred_files() {
    let Some(upstream) = github_only_fixture(
        "github_only_recovers_available_changes_with_thousands_of_deferred_files",
    ) else {
        return;
    };
    fs::write(upstream.join("a.txt"), "shared original line\nold\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Shared baseline"]);
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    let renamed = "z [renamed]\nfile.txt";
    git(&upstream, &["mv", "a.txt", renamed]);
    fs::write(upstream.join(renamed), "shared original line\nnew\n").unwrap();
    fs::create_dir(upstream.join("generated")).unwrap();
    for index in 0..3_100 {
        fs::write(
            upstream.join(format!("generated/file-{index}.txt")),
            "deferred\n",
        )
        .unwrap();
    }
    fs::write(upstream.join("zz.txt"), "available\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Defer generated files"]);
    let head = git(&upstream, &["rev-parse", "HEAD"]);
    let sizes = std::collections::HashMap::from([
        (git(&upstream, &["rev-parse", "HEAD^:a.txt"]), 25),
        (
            git(&upstream, &["rev-parse", &format!("HEAD:{renamed}")]),
            25,
        ),
        (git(&upstream, &["rev-parse", "HEAD:zz.txt"]), 10),
    ]);
    let mut remaining = 100;
    let comparison = diffest_core::PullComparison::fetch(
        "acme/widgets",
        42,
        [&base, &head],
        Some(&base),
        1,
        None,
        diffest_core::PullBlobs::Automatic {
            trees: &github_trees(&upstream, [&base, &head], &sizes),
            remaining: &mut remaining,
            per_file: 50,
        },
        |_| {},
    )
    .unwrap();
    let mut files = Vec::new();
    comparison.recover_files(&mut files, 3_102).unwrap();
    assert_eq!(
        files.iter().filter(|file| file.needs_patch()).count(),
        3_100
    );
    let change = files.iter().find(|file| file.path == renamed).unwrap();
    assert_eq!(change.previous_path.as_deref(), Some("a.txt"));
    assert!(change.patch.contains("-old\n+new"));
    assert!(
        files
            .iter()
            .any(|file| file.path == "zz.txt" && file.patch.contains("+available"))
    );
}

#[cfg(unix)]
#[test]
fn github_only_defers_large_path_lists_until_the_pinned_review_is_requested() {
    use std::{io::Write, process::Stdio};

    let Some(upstream) = github_only_fixture(
        "github_only_defers_large_path_lists_until_the_pinned_review_is_requested",
    ) else {
        return;
    };
    git(
        &upstream,
        &["commit", "--allow-empty", "-m", "Shared baseline"],
    );
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    fs::write(upstream.join("example"), "hello\n").unwrap();
    let blob = git(&upstream, &["hash-object", "-w", "example"]);
    // Build the tree directly to avoid platform-specific checkout path limits.
    // The paths alone exceed 16 MiB, although all 5,000 files share six bytes.
    let tree = |entries: String| {
        let mut child = Command::new("git")
            .current_dir(&upstream)
            .arg("mktree")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(entries.as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    let mut root = tree(
        (0..5_000)
            .map(|i| format!("100644 blob {blob}\tfile-{i:04}\n"))
            .collect(),
    );
    let folder = "d".repeat(200);
    for _ in 0..17 {
        root = tree(format!("040000 tree {root}\t{folder}\n"));
    }
    let head = git(
        &upstream,
        &["commit-tree", &root, "-p", &base, "-m", "Long paths"],
    );
    git(&upstream, &["update-ref", "refs/pull/42/head", &head]);

    let mut remaining = 1_000_000;
    let automatic = diffest_core::PullComparison::fetch(
        "acme/widgets",
        42,
        [&base, &head],
        Some(&base),
        1,
        None,
        diffest_core::PullBlobs::Automatic {
            trees: &github_trees(
                &upstream,
                [&base, &head],
                &std::collections::HashMap::from([(blob, 6)]),
            ),
            remaining: &mut remaining,
            per_file: 50,
        },
        |_| panic!("A partial index must not replace the GitHub preview"),
    );
    let error = automatic.err().unwrap();
    assert!(error.contains("explicit download"), "{error}");
    assert_eq!(remaining, 1_000_000);

    let comparison = diffest_core::PullComparison::fetch(
        "acme/widgets",
        42,
        [&base, &head],
        Some(&base),
        1,
        None,
        diffest_core::PullBlobs::Requested,
        |paths| {
            assert_eq!(paths.len(), 5_000);
            assert!(paths.last().unwrap().path.ends_with("/file-4999"));
        },
    )
    .unwrap();
    let mut files = Vec::new();
    comparison.recover_files(&mut files, 5_000).unwrap();
    let last = files.last().unwrap();
    assert!(last.path.ends_with("/file-4999"));
    assert_eq!(last.additions, 1);
    assert!(!last.needs_patch());
}

#[test]
fn github_only_skips_automatic_tree_fetches_when_even_short_paths_would_overflow() {
    let temp = tempfile::tempdir().unwrap();
    let upstream = init_project(temp.path());
    git(
        &upstream,
        &["commit", "--allow-empty", "-m", "Shared baseline"],
    );
    fs::write(upstream.join("x"), "hello\n").unwrap();
    git(&upstream, &["add", "x"]);
    git(&upstream, &["commit", "-m", "One-byte path"]);
    let record = git(
        &upstream,
        &["diff", "--raw", "--no-abbrev", "-z", "HEAD^", "HEAD"],
    );
    let count = 16 * 1024 * 1024 / record.len();
    assert!(diffest_core::PullComparison::can_index_automatically(count));
    assert!(!diffest_core::PullComparison::can_index_automatically(
        count + 1
    ));
}

#[cfg(unix)]
#[test]
fn github_only_keeps_independent_patches_when_an_omitted_rename_is_deferred() {
    let Some(upstream) = github_only_fixture(
        "github_only_keeps_independent_patches_when_an_omitted_rename_is_deferred",
    ) else {
        return;
    };
    fs::write(upstream.join("old.txt"), "shared original line\nold\n").unwrap();
    fs::write(upstream.join("updated.txt"), "before\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Shared baseline"]);
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    let mut prefix = Vec::new();
    for index in 0..3_000 {
        let path = format!("file-{index:04}");
        fs::write(upstream.join(&path), "line\n").unwrap();
        prefix.push(diffest_core::PullFile {
            path,
            previous_path: None,
            status: 'A',
            patch: "@@ -0,0 +1 @@\n+line".into(),
            pages: None,
            additions: 1,
            deletions: 0,
            unavailable: false,
        });
    }
    git(&upstream, &["mv", "old.txt", "renamed.txt"]);
    fs::write(upstream.join("renamed.txt"), "shared original line\nnew\n").unwrap();
    fs::write(upstream.join("updated.txt"), "after\n").unwrap();
    fs::write(upstream.join("visible.txt"), "available\n").unwrap();
    git(&upstream, &["add", "."]);
    git(
        &upstream,
        &["commit", "-m", "Changes beyond the files response"],
    );
    let head = git(&upstream, &["rev-parse", "HEAD"]);
    let blob = |spec| git(&upstream, &["rev-parse", spec]);
    let sizes = std::collections::HashMap::from([
        (blob("HEAD:file-0000"), 5),
        (blob("HEAD^:old.txt"), 25),
        (blob("HEAD:renamed.txt"), 25),
        (blob("HEAD^:updated.txt"), 7),
        (blob("HEAD:updated.txt"), 6),
        (blob("HEAD:visible.txt"), 10),
    ]);
    // A missing old size makes both additions possible destinations. If both
    // sizes are known, the 10-byte addition cannot be the 25-byte file's rename.
    for (unknown, per_file, expect_addition) in [
        (Some("HEAD:renamed.txt"), 50, true),
        (Some("HEAD^:old.txt"), 50, false),
        (None, 20, true),
    ] {
        let mut available = sizes.clone();
        if let Some(spec) = unknown {
            available.remove(&blob(spec));
        }
        let comparison = diffest_core::PullComparison::fetch(
            "acme/widgets",
            42,
            [&base, &head],
            Some(&base),
            1,
            None,
            diffest_core::PullBlobs::Automatic {
                trees: &github_trees(&upstream, [&base, &head], &available),
                remaining: &mut 20_000,
                per_file,
            },
            |_| {},
        )
        .unwrap();
        let mut files = prefix.clone();
        assert!(comparison.recover_files(&mut files, 3_002).is_err());
        assert_eq!(files.len(), prefix.len());
        comparison.recover_files(&mut files, 3_003).unwrap();
        let recovered = &files[3_000..];
        assert!(
            recovered
                .iter()
                .any(|file| file.path == "updated.txt" && file.patch.contains("-before\n+after"))
        );
        assert_eq!(
            recovered
                .iter()
                .any(|file| file.path == "visible.txt" && file.patch.contains("+available")),
            expect_addition
        );
        assert!(
            files.len() < 3_003,
            "Load missing changes must remain available"
        );
        assert!(
            !recovered
                .iter()
                .any(|file| matches!(file.path.as_str(), "old.txt" | "renamed.txt"))
        );
    }
    let comparison = diffest_core::PullComparison::fetch(
        "acme/widgets",
        42,
        [&base, &head],
        Some(&base),
        1,
        None,
        diffest_core::PullBlobs::Requested,
        |_| {},
    )
    .unwrap();
    assert!(comparison.recover_files(&mut prefix, 3_002).is_err());
    comparison.recover_files(&mut prefix, 3_003).unwrap();
    assert_eq!(prefix.len(), 3_003);
    let rename = prefix
        .iter()
        .find(|file| file.path == "renamed.txt")
        .unwrap();
    assert_eq!(rename.previous_path.as_deref(), Some("old.txt"));
    assert!(rename.patch.contains("-old\n+new"));
}

#[cfg(unix)]
#[test]
fn github_only_checks_the_pinned_symlink_blob_before_recovering_an_omitted_file() {
    let Some(upstream) = github_only_fixture(
        "github_only_checks_the_pinned_symlink_blob_before_recovering_an_omitted_file",
    ) else {
        return;
    };
    fs::write(upstream.join("target.txt"), "unrelated contents\n").unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Original target"]);
    let base = git(&upstream, &["rev-parse", "HEAD"]);
    std::os::unix::fs::symlink("target.txt", upstream.join("link")).unwrap();
    git(&upstream, &["add", "."]);
    git(&upstream, &["commit", "-m", "Add symlink"]);
    let head = git(&upstream, &["rev-parse", "HEAD"]);
    let mut remaining = 100_000;
    let comparison = diffest_core::PullComparison::fetch(
        "acme/widgets",
        42,
        [&base, &head],
        Some(&base),
        1,
        None,
        diffest_core::PullBlobs::Automatic {
            trees: &github_trees(&upstream, [&base, &head], &Default::default()),
            remaining: &mut remaining,
            per_file: 50_000,
        },
        |_| {},
    )
    .unwrap();
    let mut files = Vec::new();
    comparison.recover_files(&mut files, 1).unwrap();
    let link = &mut files[0];
    assert!(link.needs_patch());
    let blob = git(&upstream, &["rev-parse", "HEAD:link"]);
    assert_eq!(
        comparison.deferred_blobs(link),
        Some([None, Some(blob.as_str())])
    );
    let pair = diffest_core::PullFilePair::new().unwrap();
    let mut store = diffest_core::PatchStore::default();
    fs::write(pair.after(), "unrelated contents\n").unwrap();
    link.recover_patch(&pair, Some(&comparison), &mut store, &mut remaining);
    assert!(
        link.needs_patch(),
        "the target file is not the symlink blob"
    );
    assert!(link.patch.is_empty());

    fs::write(pair.after(), "target.txt").unwrap();
    link.recover_patch(&pair, None, &mut store, &mut remaining);
    assert!(
        link.needs_patch(),
        "counts alone cannot verify a missing entry"
    );
    link.recover_patch(&pair, Some(&comparison), &mut store, &mut remaining);
    assert!(!link.needs_patch());
    assert!(link.patch.contains("+target.txt"));
    assert!(link.patch.contains("new file mode 120000"));
}
