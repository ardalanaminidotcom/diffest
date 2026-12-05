use diffest_core::{
    Application, ComparisonMode,
    category_settings::{CategoryRule, CategorySettings},
};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

fn git(checkout: &Path, args: &[&str]) {
    let output = Command::new("git")
        .current_dir(checkout)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn init_project(directory: &Path) -> PathBuf {
    let checkout = directory.join("project");
    fs::create_dir(&checkout).unwrap();
    git(&checkout, &["init", "-b", "main"]);
    git(&checkout, &["config", "user.name", "Diffest Tests"]);
    git(&checkout, &["config", "user.email", "tests@example.com"]);
    checkout.canonicalize().unwrap()
}

#[test]
fn changed_files_use_first_matching_glob_and_choose_the_rename_destination() {
    let temp = tempfile::tempdir().unwrap();
    let checkout = init_project(temp.path());
    fs::write(checkout.join("old.md"), "Rename me\n").unwrap();
    fs::write(checkout.join("deleted.md"), "Delete me\n").unwrap();
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "Initial commit"]);

    git(&checkout, &["mv", "old.md", "new.rs"]);
    git(&checkout, &["rm", "deleted.md"]);
    fs::write(checkout.join("unknown.asset"), "").unwrap();
    git(&checkout, &["add", "."]);
    git(&checkout, &["commit", "-m", "Changed files"]);

    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let project = app.register_project(&checkout).unwrap().project;
    let files = app
        .compare_revisions(&checkout, "HEAD^", "HEAD", ComparisonMode::Between)
        .unwrap()
        .files;
    let paths = files
        .iter()
        .map(|file| file.path.clone())
        .collect::<Vec<_>>();
    let settings = CategorySettings::new(&temp.path().join("home"));
    let project_settings = project
        .main_checkout
        .as_deref()
        .unwrap()
        .join(".diffest/settings.json");
    fs::create_dir_all(project_settings.parent().unwrap()).unwrap();
    fs::write(
        &project_settings,
        r#"{"categoryRules":[{"glob":"new.rs","category":"Implementation","subcategory":"Core"},{"glob":"**/*.rs","category":"Rust"},{"glob":"**/*.md","category":"Docs"}]}"#,
    )
    .unwrap();
    let categories = settings
        .read(project.main_checkout.as_deref(), &paths)
        .categories;
    for (file, category) in files.iter().zip(&categories) {
        match file.status {
            'R' => {
                assert_eq!(category.category, "Implementation");
                assert_eq!(category.subcategory.as_deref(), Some("Core"));
            }
            'D' => assert_eq!(category.category, "Docs"),
            'A' => assert_eq!(category.category, "Source"),
            _ => panic!("Unexpected status {}", file.status),
        }
    }
    assert_eq!(categories.len(), 3);
}

#[test]
fn both_settings_resets_restore_inheritance_across_linked_worktrees() {
    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    git(&main, &["commit", "--allow-empty", "-m", "Initial commit"]);
    git(&main, &["worktree", "add", "-b", "topic", "../linked"]);
    let linked = temp.path().join("linked");
    let app = Application::new(temp.path().join("diffest.sqlite3"));
    let project = app.register_project(&linked).unwrap().project;
    assert_eq!(project.main_checkout.as_deref(), Some(main.as_path()));

    let settings = CategorySettings::new(&temp.path().join("home"));
    let paths = [
        "src/lib.rs",
        "src/unit.test.ts",
        "src/docs/start.md",
        "dist/lib.rs",
        "data.csv",
    ]
    .map(str::to_owned);
    let read = || settings.read(project.main_checkout.as_deref(), &paths);
    let categories = |snapshot: diffest_core::category_settings::Categorization| {
        snapshot
            .categories
            .into_iter()
            .map(|file| file.category)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        categories(read()),
        ["Source", "Tests", "Docs", "Generated", "Source"]
    );
    let global = read().global;
    let project = read().project.unwrap();
    assert_eq!(project.path, main.join(".diffest/settings.json"));
    assert_eq!(global.path, temp.path().join("home/.diffest/settings.json"));
    settings
        .save(
            None,
            &global.version.unwrap(),
            Some(vec![CategoryRule {
                glob: "**/*.rs".into(),
                category: "Global Rust".into(),
                subcategory: None,
            }]),
        )
        .unwrap();
    assert_eq!(
        categories(read()),
        ["Global Rust", "Source", "Source", "Global Rust", "Source"]
    );

    fs::create_dir_all(project.path.parent().unwrap()).unwrap();
    fs::write(
        &project.path,
        r#"{"categoryRules":[],"defaultLayout":"split"}"#,
    )
    .unwrap();
    let customized_project = read().project.unwrap();
    assert!(customized_project.custom);
    assert_eq!(categories(read()), ["Source"; 5]);
    settings
        .save(Some(&main), &customized_project.version.unwrap(), None)
        .unwrap();
    assert_eq!(
        categories(read()),
        ["Global Rust", "Source", "Source", "Global Rust", "Source"]
    );
    assert!(!read().project.unwrap().custom);
    assert_eq!(
        fs::read_to_string(&project.path).unwrap().trim(),
        "{\n  \"defaultLayout\": \"split\"\n}"
    );
    assert!(!linked.join(".diffest/settings.json").exists());

    settings
        .save(None, &read().global.version.unwrap(), None)
        .unwrap();
    assert!(!read().global.custom);
    assert_eq!(
        categories(read()),
        ["Source", "Tests", "Docs", "Generated", "Source"]
    );
}

#[test]
fn manual_edits_reload_and_invalid_files_keep_the_last_valid_rules() {
    let temp = tempfile::tempdir().unwrap();
    let settings = CategorySettings::new(temp.path());
    let paths = ["src/lib.rs".into()];
    let read = || settings.read(None, &paths);
    let initial = read().global;
    fs::create_dir_all(initial.path.parent().unwrap()).unwrap();
    let manual = r#"{"categoryRules":[{"glob":"**/*.rs","category":"Manual"}]}"#;
    fs::write(&initial.path, manual).unwrap();
    let snapshot = read();
    assert_eq!(snapshot.categories[0].category, "Manual");
    assert!(snapshot.global.error.is_none());

    let error = settings
        .save(None, &initial.version.unwrap(), Some(vec![]))
        .unwrap_err();
    assert!(error.contains("changed on disk"));
    assert_eq!(fs::read_to_string(&initial.path).unwrap(), manual);

    for (invalid, expected) in [
        ("{", "EOF"),
        (
            r#"{"categoryRules":[{"glob":"[","category":"Broken"}]}"#,
            "Rule 1",
        ),
    ] {
        fs::write(&initial.path, invalid).unwrap();
        let snapshot = read();
        assert_eq!(snapshot.categories[0].category, "Manual");
        let error = snapshot.global.error.unwrap();
        assert!(error.contains(initial.path.to_str().unwrap()));
        assert!(error.contains(expected), "{error}");
    }

    fs::write(
        &initial.path,
        r#"{"categoryRules":[{"glob":"**/*.rs","category":"Updated"}]}"#,
    )
    .unwrap();
    assert_eq!(read().categories[0].category, "Updated");
    fs::remove_file(&initial.path).unwrap();
    assert_eq!(read().categories[0].category, "Source");
}

#[test]
fn global_layout_reloads_from_json_and_preserves_category_rules() {
    use diffest_core::DiffLayout;

    let temp = tempfile::tempdir().unwrap();
    let settings = CategorySettings::new(temp.path());
    let initial = settings.read(None, &[]);
    assert_eq!(initial.default_diff_layout, DiffLayout::Unified);
    let path = initial.global.path;
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(
        &path,
        r#"{"categoryRules":[{"glob":"*.txt","category":"Text"}]}"#,
    )
    .unwrap();

    assert!(
        settings
            .save_default_diff_layout(
                initial.global.version.as_deref().unwrap(),
                DiffLayout::Split
            )
            .is_err()
    );
    let read = settings.read(None, &[]);
    settings
        .save_default_diff_layout(read.global.version.as_deref().unwrap(), DiffLayout::Split)
        .unwrap();

    let settings = CategorySettings::new(temp.path());
    let reopened = settings.read(None, &["change.txt".into()]);
    assert_eq!(reopened.default_diff_layout, DiffLayout::Split);
    assert_eq!(reopened.categories[0].category, "Text");
    settings
        .save(None, reopened.global.version.as_deref().unwrap(), None)
        .unwrap();
    assert_eq!(
        settings.read(None, &[]).default_diff_layout,
        DiffLayout::Split
    );

    fs::write(&path, r#"{"defaultDiffLayout":"invalid"}"#).unwrap();
    let invalid = settings.read(None, &[]);
    assert_eq!(invalid.default_diff_layout, DiffLayout::Split);
    assert!(invalid.global.error.unwrap().contains("defaultDiffLayout"));

    fs::write(&path, "{}").unwrap();
    assert_eq!(
        settings.read(None, &[]).default_diff_layout,
        DiffLayout::Unified
    );
}

#[test]
fn settings_keep_previous_rules_when_a_glob_exceeds_the_limit() {
    let temp = tempfile::tempdir().unwrap();
    let settings = CategorySettings::new(temp.path());
    let paths = ["source.rs".to_string()];
    let global = settings.read(None, &paths).global;
    fs::create_dir_all(global.path.parent().unwrap()).unwrap();
    fs::write(&global.path, r#"{"categoryRules":[{"glob":"*.rs","category":"Custom"}]}"#).unwrap();
    assert_eq!(settings.read(None, &paths).categories[0].category, "Custom");

    let oversized = serde_json::json!({
        "categoryRules": [{"glob": "x".repeat(513), "category": "Oversized"}]
    });
    fs::write(&global.path, oversized.to_string()).unwrap();
    let snapshot = settings.read(None, &paths);
    assert_eq!(snapshot.categories[0].category, "Custom");
    assert!(snapshot.global.error.unwrap().contains("exceeds 512 bytes"));
}

#[test]
fn saving_settings_that_exceed_the_read_limit_preserves_the_original_file() {
    use diffest_core::DiffLayout;

    let temp = tempfile::tempdir().unwrap();
    let settings = CategorySettings::new(temp.path());
    let global = settings.read(None, &[]).global;
    fs::create_dir_all(global.path.parent().unwrap()).unwrap();
    let compact = serde_json::json!({"extra": "x".repeat(256 * 1024 - 24)}).to_string();
    fs::write(&global.path, &compact).unwrap();
    let before = settings.read(None, &[]);
    assert!(before.global.error.is_none());

    let error = settings
        .save_default_diff_layout(
            before.global.version.as_deref().unwrap(),
            DiffLayout::Split,
        )
        .unwrap_err();
    assert!(error.contains("Settings exceed 256 KiB"), "{error}");
    assert_eq!(fs::read_to_string(&global.path).unwrap(), compact);
    assert_eq!(
        settings.read(None, &[]).default_diff_layout,
        DiffLayout::Unified
    );
}

#[test]
fn empty_category_groups_persist_and_inherit_until_reset() {
    use diffest_core::category_settings::FileSidebarLayout;

    let temp = tempfile::tempdir().unwrap();
    let main = init_project(temp.path());
    let settings = CategorySettings::new(temp.path());
    let initial = settings.read(None, &[]).global;
    settings
        .save_with_groups(
            None,
            initial.version.as_deref().unwrap(),
            Some(initial.rules),
            vec![diffest_core::category_settings::FileCategory {
                category: "Config".into(),
                subcategory: Some("CI".into()),
            }],
        )
        .unwrap();
    let version = settings.read(None, &[]).global.version.unwrap();
    settings
        .save_file_sidebar_layout(&version, FileSidebarLayout::Flat)
        .unwrap();

    let settings = CategorySettings::new(temp.path());
    let saved = settings.read(Some(&main), &["README.md".into()]);
    let project = saved.project.unwrap();
    assert!(!project.custom);
    assert_eq!(project.groups[0].category, "Config");
    assert_eq!(project.groups[0].subcategory.as_deref(), Some("CI"));
    assert_eq!(saved.categories[0].category, "Docs");
    assert_eq!(saved.file_sidebar_layout, FileSidebarLayout::Flat);

    settings
        .save(None, saved.global.version.as_deref().unwrap(), None)
        .unwrap();
    let reset = settings.read(Some(&main), &[]);
    assert!(reset.project.unwrap().groups.is_empty());
    assert_eq!(reset.file_sidebar_layout, FileSidebarLayout::Flat);
}

#[test]
fn file_sidebar_layout_defaults_to_hierarchy_and_round_trips() {
    use diffest_core::category_settings::FileSidebarLayout;

    let temp = tempfile::tempdir().unwrap();
    let settings = CategorySettings::new(temp.path());
    let initial = settings.read(None, &[]);
    assert_eq!(initial.file_sidebar_layout, FileSidebarLayout::Hierarchy);
    settings
        .save_file_sidebar_layout(initial.global.version.as_deref().unwrap(), FileSidebarLayout::Flat)
        .unwrap();
    let reopened = CategorySettings::new(temp.path()).read(None, &[]);
    assert_eq!(reopened.file_sidebar_layout, FileSidebarLayout::Flat);
}
