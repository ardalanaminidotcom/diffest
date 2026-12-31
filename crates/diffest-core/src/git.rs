use crate::{
    ChangedFile, PatchPages, PatchSide, PatchVersion, Revisions, Worktree, WorktreePatch,
    patches::PatchStore,
};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsStr,
    fmt::Write as _,
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, Read},
    iter::once,
    path::{Path, PathBuf},
    process::{ChildStdout, Command, Stdio},
    thread,
};

pub(crate) const GIT_OUTPUT_LIMIT: usize = 16 * 1024 * 1024;
const MISSING_MODE: &str = "000000";
pub(crate) const SYMLINK_MODE: &str = "120000";
pub(crate) const GITLINK_MODE: &str = "160000";

const PATCH_OPTIONS: &[&str] = &[
    "--color=never",
    "--no-ext-diff",
    "--no-textconv",
    "--submodule=short",
    "--ignore-submodules=none",
    "--unified=3",
];

pub(crate) fn git(directory: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    git_with_paths(directory, args, &[])
}

pub(crate) fn git_with_paths(
    directory: &Path,
    args: &[&str],
    paths: &[&OsStr],
) -> Result<Vec<u8>, String> {
    git_with_index(directory, args, paths, None)
}

fn git_with_index(
    directory: &Path,
    args: &[&str],
    paths: &[&OsStr],
    index: Option<&Path>,
) -> Result<Vec<u8>, String> {
    git_with_storage(directory, args, paths, index, None).map(|(output, _)| output)
}

pub(crate) struct ReviewObjects {
    pub directory: PathBuf,
    pub alternate: String,
}

#[derive(Clone, Copy)]
pub(crate) enum ObjectSource<'a> {
    Snapshot(&'a ReviewObjects),
    Pull(Option<&'a ReviewObjects>),
    PullCache(Option<&'a str>),
}

pub(crate) fn git_with_objects(
    checkout: &Path,
    args: &[&str],
    paths: &[&OsStr],
    objects: Option<ObjectSource<'_>>,
) -> Result<Vec<u8>, String> {
    git_with_storage(checkout, args, paths, None, objects).map(|(output, _)| output)
}

pub(crate) fn git_with_diagnostics(
    directory: &Path,
    args: &[&str],
) -> Result<(Vec<u8>, Vec<u8>), String> {
    git_with_storage(directory, args, &[], None, None)
}

fn git_with_storage(
    directory: &Path,
    args: &[&str],
    paths: &[&OsStr],
    index: Option<&Path>,
    objects: Option<ObjectSource<'_>>,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    // Review diffs use streaming readers. Do not truncate the local index
    // records needed to verify a staging operation.
    let listing = matches!(
        args,
        ["ls-files", ..] | ["--literal-pathspecs", "ls-files", ..]
    );
    run_git(
        directory,
        args,
        paths,
        index,
        objects,
        Stdio::null(),
        |stdout| {
            let mut output = Vec::new();
            stdout
                .take(if listing {
                    u64::MAX
                } else {
                    GIT_OUTPUT_LIMIT as u64 + 1
                })
                .read_to_end(&mut output)
                .map_err(|error| format!("Cannot read Git output: {error}"))?;
            if !listing && output.len() > GIT_OUTPUT_LIMIT {
                return Err("Git output exceeds the 16 MiB limit.".into());
            }
            Ok(output)
        },
        Vec::as_slice,
    )
}

pub(crate) fn stream_git(
    directory: &Path,
    args: &[&str],
    objects: Option<ObjectSource<'_>>,
    read: impl FnOnce(ChildStdout) -> Result<(), String>,
) -> Result<(), String> {
    run_git(
        directory,
        args,
        &[],
        None,
        objects,
        Stdio::null(),
        read,
        |_| &[],
    )
    .map(|_| ())
}

const NONINTERACTIVE_CREDENTIALS: &str = "credential.interactive=false";

fn run_git<T>(
    directory: &Path,
    args: &[&str],
    paths: &[&OsStr],
    index: Option<&Path>,
    objects: Option<ObjectSource<'_>>,
    input: Stdio,
    read: impl FnOnce(ChildStdout) -> Result<T, String>,
    failure_output: fn(&T) -> &[u8],
) -> Result<(T, Vec<u8>), String> {
    let mut command = Command::new("git");
    command
        .current_dir(directory)
        .env_remove("GIT_DIR")
        .env_remove("GIT_COMMON_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("GIT_OPTIONAL_LOCKS", "0")
        // Keep index operations from using a checkout-configured fsmonitor hook.
        .args(["-c", "core.fsmonitor=false"]);
    let mut fetch_options = args.chunks_exact(2).take_while(|pair| pair[0] == "-c");
    let option_count = fetch_options.clone().count() * 2;
    if args.first() == Some(&"clone") {
        command
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ALLOW_PROTOCOL", "file:git:http:https:ssh");
    }
    if args.get(option_count) == Some(&"fetch") {
        command
            .env("GIT_TERMINAL_PROMPT", "0")
            .args(["-c", "protocol.ext.allow=never"]);
        if fetch_options.any(|pair| pair[1] == NONINTERACTIVE_CREDENTIALS) {
            command
                .env("GIT_ASKPASS", "")
                .env("SSH_ASKPASS", "")
                .env("SSH_ASKPASS_REQUIRE", "never")
                .env("GCM_INTERACTIVE", "never");
        }
    }
    if matches!(args, ["-c", _, "merge" | "rebase", ..]) {
        command
            .env("GIT_EDITOR", "true")
            .env("GIT_SEQUENCE_EDITOR", "true")
            .args(["-c", "submodule.recurse=false"]);
    }
    command.args(args).args(paths);
    if let Some(index) = index {
        command.env("GIT_INDEX_FILE", index);
    }
    let storage = match objects {
        Some(ObjectSource::Snapshot(objects)) => Some(objects),
        Some(ObjectSource::Pull(objects)) => {
            // Local replacements must never change the contents of a GitHub object.
            command
                .env("GIT_NO_REPLACE_OBJECTS", "1")
                .env("GIT_NO_LAZY_FETCH", "1");
            objects
        }
        Some(ObjectSource::PullCache(token)) => {
            // This bare repository belongs to the review. Do not inherit URL
            // rewrites, helpers, alternate object stores or diff drivers.
            command
                .env_remove("GIT_CONFIG_PARAMETERS")
                .env_remove("GIT_CONFIG")
                .env_remove("GIT_OBJECT_DIRECTORY")
                .env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES")
                .env("GIT_CONFIG_COUNT", "0")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", directory.join("no-global-config"))
                .env("GIT_NO_REPLACE_OBJECTS", "1")
                .env("GIT_NO_LAZY_FETCH", "1")
                .env("GIT_ALLOW_PROTOCOL", "https")
                .env("GIT_TERMINAL_PROMPT", "0")
                .env("GIT_ASKPASS", "");
            if let Some(token) = token {
                use base64::{Engine as _, engine::general_purpose::STANDARD};
                // Never put credentials in the URL, process arguments or Git config on disk.
                let basic = STANDARD.encode(format!("x-access-token:{token}"));
                command
                    .env("GIT_CONFIG_COUNT", "1")
                    .env("GIT_CONFIG_KEY_0", "http.https://github.com/.extraHeader")
                    .env(
                        "GIT_CONFIG_VALUE_0",
                        format!("Authorization: Basic {basic}"),
                    );
            }
            None
        }
        None => None,
    };
    if let Some(objects) = storage {
        command
            .env("GIT_OBJECT_DIRECTORY", &objects.directory)
            .env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &objects.alternate);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .stdin(input)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Cannot run Git in {}: {error}", directory.display()))?;
    let stdout = child.stdout.take().expect("Git stdout is piped");
    let stderr = child.stderr.take().expect("Git stderr is piped");
    let (status, stdout, stderr) = thread::scope(|scope| -> Result<_, String> {
        let diagnostics = scope.spawn(move || -> io::Result<Vec<u8>> {
            let mut stderr = stderr;
            let mut message = Vec::new();
            stderr.by_ref().take(8192).read_to_end(&mut message)?;
            io::copy(&mut stderr, &mut io::sink())?;
            Ok(message)
        });
        let output = read(stdout);
        if output.is_err() {
            let _ = child.kill();
        }
        let status = child
            .wait()
            .map_err(|error| format!("Cannot wait for Git: {error}"))?;
        let output = output?;
        let message = diagnostics
            .join()
            .expect("Git stderr reader")
            .map_err(|error| format!("Cannot read Git diagnostics: {error}"))?;
        Ok((status, output, message))
    })?;
    if status.success() || (args.starts_with(&["diff", "--no-index"]) && status.code() == Some(1)) {
        Ok((stdout, stderr))
    } else {
        let command = if args.starts_with(&["-c"]) { args[2] } else { args[0] };
        let stderr = String::from_utf8_lossy(&stderr);
        let stdout = if matches!(command, "merge" | "rebase") {
            let output = failure_output(&stdout);
            String::from_utf8_lossy(&output[..output.len().min(8192)])
        } else {
            "".into()
        };
        let detail = [stderr.trim(), stdout.trim()].into_iter()
            .filter(|message| !message.is_empty()).collect::<Vec<_>>().join("\n");
        if detail.is_empty() {
            return Err(format!("Git {command}: {status}"));
        }
        Err(format!("Git {command}: {detail}"))
    }
}

fn resolve_path(directory: &Path, option: &str) -> Result<PathBuf, String> {
    let output = git(directory, &["rev-parse", "--path-format=absolute", option])?;
    let path = std::str::from_utf8(&output).map_err(|_| "Git checkout paths must be UTF-8")?;
    let path = Path::new(path.strip_suffix('\n').unwrap_or(path));
    path.canonicalize()
        .map_err(|error| format!("Cannot open {}: {error}", path.display()))
}

pub(crate) fn checkout_root(directory: &Path) -> Result<PathBuf, String> {
    resolve_path(directory, "--show-toplevel")
}

pub(crate) fn common_directory(checkout: &Path) -> Result<PathBuf, String> {
    resolve_path(checkout, "--git-common-dir")
}

pub(crate) fn worktree_directory(checkout: &Path) -> Result<PathBuf, String> {
    resolve_path(checkout, "--absolute-git-dir")
}

pub(crate) fn worktree_head_watch_path(checkout: &Path) -> Result<PathBuf, String> {
    let directory = worktree_directory(checkout)?;
    let reftable = git(checkout, &["rev-parse", "--show-ref-format"])
        .is_ok_and(|format| format == b"reftable\n");
    Ok(directory.join(if reftable { "reftable/tables.list" } else { "HEAD" }))
}

pub(crate) fn worktrees(
    common_directory: &Path,
    main_hint: &Path,
) -> Result<(Option<PathBuf>, Vec<Worktree>), String> {
    let output = git(
        common_directory,
        &["--git-dir=.", "worktree", "list", "--porcelain", "-z"],
    )?;
    let output = std::str::from_utf8(&output).map_err(|_| "Git checkout paths must be UTF-8")?;
    let mut main_checkout = None;
    let mut worktrees = Vec::new();
    let mut records = output
        .split("\0\0")
        .filter(|record| !record.is_empty())
        .peekable();
    if records.peek().is_none() {
        return Err("Git returned no worktrees for the project".into());
    }
    for (index, record) in records.enumerate() {
        let mut fields = record.split('\0');
        let Some(path) = fields
            .next()
            .and_then(|field| field.strip_prefix("worktree "))
        else {
            return Err("Unexpected output from Git worktree list".into());
        };
        let path = PathBuf::from(path);
        let mut path = path.canonicalize().unwrap_or(path);

        let mut branch = None;
        let mut available = true;
        for field in fields {
            if let Some(name) = field.strip_prefix("branch refs/heads/") {
                branch = Some(name.into());
            }
            if field == "bare" || field == "prunable" || field.starts_with("prunable ") {
                available = false;
            }
        }
        if index == 0 && available {
            // Git can report the metadata directory instead of a separate main checkout.
            let Some(checkout) = main_worktree(common_directory, &path, main_hint) else {
                continue;
            };
            main_checkout = Some(checkout.clone());
            path = checkout;
        }
        if available {
            worktrees.push(Worktree { path, branch });
        }
    }
    Ok((main_checkout, worktrees))
}

fn main_worktree(common_directory: &Path, reported: &Path, main_hint: &Path) -> Option<PathBuf> {
    let verify = |candidate: &Path| {
        let root = checkout_root(candidate).ok()?;
        (root != common_directory && worktree_directory(&root).ok()?.as_path() == common_directory)
            .then_some(root)
    };
    for candidate in [reported, main_hint] {
        if candidate != common_directory
            && let Some(checkout) = verify(candidate)
        {
            return Some(checkout);
        }
    }
    let configured = git(
        common_directory,
        &["--git-dir=.", "config", "--path", "--get", "core.worktree"],
    )
    .ok()?;
    let path = os_path(configured.strip_suffix(b"\n").unwrap_or(&configured)).ok()?;
    verify(&common_directory.join(path))
}

pub(crate) fn fetch_branches(checkout: &Path, background: bool) -> Result<(), String> {
    check_transport_config(checkout)?;
    let options = if background {
        noninteractive_fetch_options(checkout)
    } else {
        Vec::new()
    };
    without_hooks(checkout, None, |run| {
        let fetch = |args: &[&str]| run(&[options.as_slice(), args].concat());
        fetch(&[
            "fetch",
            "--all",
            "--no-recurse-submodules",
            "--no-auto-maintenance",
            "--no-prune",
        ])?;
        // Explicit fetch refspecs can cover local tags; restrict pruning to remote-tracking refs.
        let stale = fetch(&[
            "fetch",
            "--all",
            "--no-recurse-submodules",
            "--no-auto-maintenance",
            "--dry-run",
            "--porcelain",
            "--prune",
            "--no-prune-tags",
        ])?;
        for line in String::from_utf8_lossy(&stale).lines() {
            if let ["-", old, _, reference] = line.split_whitespace().collect::<Vec<_>>().as_slice()
                && reference.starts_with("refs/remotes/")
            {
                run(&["update-ref", "--no-deref", "-d", reference, old])?;
            }
        }
        Ok(())
    })
}

fn noninteractive_fetch_options(checkout: &Path) -> Vec<&'static str> {
    let mut options = vec!["-c", NONINTERACTIVE_CREDENTIALS, "-c", "core.askPass="];
    if std::env::var_os("GIT_SSH_COMMAND").is_none()
        && std::env::var_os("GIT_SSH").is_none()
        && git(checkout, &["config", "--get", "core.sshCommand"]).is_err()
    {
        options.extend_from_slice(&["-c", "core.sshCommand=ssh -o BatchMode=yes"]);
    }
    options
}

pub(crate) fn has_pull_commit(checkout: &Path, sha: &str, objects: Option<&ReviewObjects>) -> bool {
    git_with_objects(
        checkout,
        &["cat-file", "-t", sha],
        &[],
        Some(ObjectSource::Pull(objects)),
    )
    .is_ok_and(|kind| kind == b"commit\n")
}

pub(crate) fn fetch_pull_objects(
    checkout: &Path,
    remote: &str,
    number: u32,
    commits: &[&str],
    objects: &ReviewObjects,
) -> Result<(), String> {
    check_transport_config(checkout)?;
    let mut args = noninteractive_fetch_options(checkout);
    without_hooks(checkout, Some(ObjectSource::Pull(Some(objects))), |run| {
        args.extend_from_slice(&[
            "fetch",
            "--no-tags",
            "--no-prune",
            "--no-prune-tags",
            "--no-write-fetch-head",
            "--no-recurse-submodules",
            "--no-auto-maintenance",
            "--refmap=",
            "--",
            remote,
        ]);
        let fetch = |refs: &[&str]| run(&[args.as_slice(), refs].concat());
        if fetch(commits).is_err() {
            let pull_ref = format!("refs/pull/{number}/head");
            fetch(&[&pull_ref])?;
            let missing: Vec<_> = commits
                .iter()
                .copied()
                .filter(|commit| !has_pull_commit(checkout, commit, Some(objects)))
                .collect();
            if !missing.is_empty() {
                fetch(&missing)?;
            }
        }
        // A moved PR ref must never substitute for the pinned commits.
        if commits
            .iter()
            .all(|commit| has_pull_commit(checkout, commit, Some(objects)))
        {
            Ok(())
        } else {
            Err("The requested pull request commits are unavailable.".into())
        }
    })
}

fn check_transport_config(checkout: &Path) -> Result<(), String> {
    check_repository_config(
        checkout,
        |key| {
            matches!(
                key,
                b"core.sshcommand"
                    | b"core.gitproxy"
                    | b"core.askpass"
                    | b"core.alternaterefscommand"
                    | b"protocol.allow"
            ) || (key.starts_with(b"credential.") && key.ends_with(b".helper"))
                || (key.starts_with(b"remote.")
                    && (key.ends_with(b".uploadpack") || key.ends_with(b".vcs")))
                || (key.starts_with(b"protocol.") && key.ends_with(b".allow"))
        },
        "Diffest cannot fetch or pull with repository-local Git command or transport overrides.",
    )
}

type GitRunner<'a> = dyn Fn(&[&str]) -> Result<Vec<u8>, String> + 'a;

fn without_hooks<T>(
    checkout: &Path,
    objects: Option<ObjectSource<'_>>,
    operation: impl FnOnce(&GitRunner<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let scratch =
        tempfile::tempdir().map_err(|error| format!("Cannot disable Git hooks: {error}"))?;
    let hooks_path = std::path::absolute(scratch.path())
        .map_err(|error| format!("Cannot resolve the temporary Git hooks path: {error}"))?;
    let hooks_path = hooks_path
        .to_str()
        .ok_or("The temporary Git hooks path is not UTF-8.")?;
    let hooks = format!("core.hooksPath={hooks_path}");
    operation(&|args| {
        let mut configured = vec!["-c", hooks.as_str()];
        configured.extend_from_slice(args);
        git_with_objects(checkout, &configured, &[], objects)
    })
}

fn check_checkout_config(checkout: &Path, integrating: bool) -> Result<(), String> {
    check_repository_config(
        checkout,
        |key| {
            (key.starts_with(b"filter.")
                && (key.ends_with(b".smudge")
                    || key.ends_with(b".clean")
                    || key.ends_with(b".process")))
                || (integrating
                    && ((key.starts_with(b"merge.") && key.ends_with(b".driver"))
                        || (key.starts_with(b"branch.") && key.ends_with(b".mergeoptions"))
                        || matches!(key, b"gpg.program" | b"gpg.ssh.defaultkeycommand" | b"rebase.instructionformat")
                        || (key.starts_with(b"gpg.") && key.ends_with(b".program"))))
        },
        "Diffest cannot switch branches or pull with repository-local Git command overrides.",
    )
}

pub(crate) fn switch_branch(checkout: &Path, reference: &str) -> Result<(), String> {
    let local = reference.strip_prefix("refs/heads/");
    let remote = reference.strip_prefix("refs/remotes/");
    if local.is_none() && remote.is_none() || local.is_some_and(|branch| branch.starts_with('-')) {
        return Err("Choose a valid local or remote branch.".into());
    }
    check_checkout_config(checkout, false)?;
    git(checkout, &["show-ref", "--verify", "--", reference])?;
    without_hooks(checkout, None, |run| {
        let mut args = vec!["switch", "--no-guess", "--no-recurse-submodules", "--no-overwrite-ignore"];
        let Some(remote) = remote else {
            args.extend(["--", local.expect("validated local ref")]);
            return run(&args).map(|_| ());
        };
        if git(checkout, &["symbolic-ref", "--quiet", reference]).is_ok() {
            return Err("Choose a remote branch rather than a symbolic ref.".into());
        }
        let (_, branch) = remote.split_once('/').ok_or("Invalid remote branch.")?;
        let refs = git(
            checkout,
            &["for-each-ref", "--format=%(refname:lstrip=2)%09%(upstream)", "refs/heads/"],
        )?;
        let refs = String::from_utf8_lossy(&refs);
        let branches: BTreeMap<_, _> = refs.lines().filter_map(|line| line.split_once('\t')).collect();
        if let Some((&tracking, _)) = branches.iter().find(|&(_, upstream)| *upstream == reference) {
            args.extend(["--", tracking]);
        } else {
            // Keep an existing local branch intact if it has a different upstream.
            let name = if branches.contains_key(branch) || branch.starts_with('-') { remote } else { branch };
            args.extend(["--track", "-c", name, "--", reference]);
        }
        run(&args).map(|_| ())
    })
}

pub(crate) fn pull_branch(checkout: &Path, rebase: bool) -> Result<(), String> {
    let head = git(checkout, &["symbolic-ref", "--quiet", "HEAD"])
        .map_err(|_| "Pull requires a checked-out branch.".to_owned())?;
    let reference = std::str::from_utf8(&head)
        .map_err(|_| "Pull requires a UTF-8 branch name.")?
        .trim_end_matches('\n');
    let remote = git(
        checkout,
        &["for-each-ref", "--format=%(upstream:remotename)", reference],
    )?;
    let remote = std::str::from_utf8(&remote)
        .map_err(|_| "Pull requires a UTF-8 remote name.")?
        .trim_end_matches('\n');
    if remote.is_empty() {
        return Err("The current branch has no upstream.".into());
    }
    check_transport_config(checkout)?;
    check_checkout_config(checkout, true)?;
    // Read the tracking reflog before fetch advances it.
    let fork_point = if rebase {
        git(checkout, &["merge-base", "--fork-point", "@{upstream}", "HEAD"])
            .ok()
            .and_then(|output| String::from_utf8(output).ok())
            .map(|output| output.trim_end_matches('\n').to_owned())
    } else {
        None
    };
    without_hooks(checkout, None, |run| {
        if remote != "." {
            run(&[
                "fetch",
                "--no-prune",
                "--no-recurse-submodules",
                "--no-auto-maintenance",
                "--",
                remote,
            ])?;
        }
        if git(checkout, &["symbolic-ref", "--quiet", "HEAD"])? != head {
            return Err("The checked-out branch changed during fetch. Try again.".into());
        }
        let upstream = resolve_commit(checkout, "@{upstream}")?;
        if rebase {
            let replay_from = fork_point.as_deref().filter(|point| {
                git(checkout, &["merge-base", "--is-ancestor", point, &upstream]).is_err()
            }).unwrap_or(&upstream);
            protect_rebase_paths(checkout, &upstream, replay_from)?;
            run(&["rebase", "--no-autostash", "--no-update-refs", "--onto", &upstream, replay_from])?;
        } else {
            run(&[
                "merge",
                "--no-edit",
                "--no-autostash",
                "--no-overwrite-ignore",
                &upstream,
            ])?;
        }
        Ok(())
    })
}

fn protect_rebase_paths(checkout: &Path, upstream: &str, replay_from: &str) -> Result<(), String> {
    let ignored = git(checkout, &["ls-files", "--others", "--ignored", "--exclude-standard", "-z"])?;
    if ignored.is_empty() {
        return Ok(());
    }
    // Rebase can replace ignored files with upstream or replayed paths, including directories.
    let paths = git(checkout, &["ls-tree", "-r", "--name-only", "-z", upstream])?;
    let range = format!("{replay_from}..HEAD");
    let replayed = git(
        checkout,
        &["log", "--format=", "--name-only", "--no-renames", "-z", &range],
    )?;
    let normalize = |path: &[u8]| path.to_ascii_lowercase();
    let ignored: BTreeSet<_> = ignored.split(|&byte| byte == 0)
        .filter(|path| !path.is_empty())
        .map(|path| normalize(path.strip_suffix(b"/").unwrap_or(path)))
        .collect();
    for path in paths.split(|&byte| byte == 0).chain(replayed.split(|&byte| byte == 0)) {
        if path.is_empty() {
            continue;
        }
        let path = normalize(path);
        let ancestors = path.iter().enumerate()
            .filter(|&(_, byte)| *byte == b'/').map(|(index, _)| &path[..index]);
        let mut prefix = path.clone();
        prefix.push(b'/');
        if ignored.contains(&path)
            || ancestors.into_iter().any(|parent| ignored.contains(parent))
            || ignored.range(prefix.clone()..).next().is_some_and(|child| child.starts_with(&prefix))
        {
            return Err(format!(
                "Pull Rebase would overwrite ignored files at {}. Move them before retrying.",
                String::from_utf8_lossy(&path),
            ));
        }
    }
    Ok(())
}

pub(crate) fn revisions(checkout: &Path) -> Result<Revisions, String> {
    // Read HEAD before the refs so a concurrent checkout is picked up by the next HEAD check.
    let (current_branch, head_commit) = worktree_head(checkout);
    let refs = git(
        checkout,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(objectname)%09%(symref)%09%(upstream)",
            "refs/heads/",
            "refs/remotes/",
            "refs/tags/",
        ],
    )?;
    let refs = String::from_utf8_lossy(&refs);
    let refs: BTreeMap<_, _> = refs
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            Some((
                fields.next()?,
                (fields.next()?, fields.next()?, fields.next()?),
            ))
        })
        .collect();
    let branches: Vec<_> = refs
        .keys()
        .filter_map(|name| name.strip_prefix("refs/heads/").map(str::to_owned))
        .collect();
    let tracked: BTreeMap<_, _> = refs
        .iter()
        .filter_map(|(name, (tip, _, upstream))| {
            if name.starts_with("refs/heads/")
                && refs
                    .get(upstream)
                    .is_some_and(|(remote_tip, _, _)| remote_tip == tip)
            {
                Some((*upstream, *name))
            } else {
                None
            }
        })
        .collect();
    let (synced_remote_branches, remote_branches): (Vec<_>, Vec<_>) = refs
        .iter()
        .filter_map(|(reference, (tip, symbolic, _))| {
            let name = reference.strip_prefix("refs/remotes/")?;
            let (_, branch) = name.split_once('/')?;
            let local = format!("refs/heads/{branch}");
            let redundant = refs.get(local.as_str()).map_or_else(
                || tracked.contains_key(reference),
                |(local, _, _)| local == tip,
            );
            symbolic.is_empty().then(|| (redundant, name.to_owned()))
        })
        .partition(|(synced, _)| *synced);
    let tags = refs
        .keys()
        .filter_map(|name| name.strip_prefix("refs/tags/").map(str::to_owned))
        .collect();
    let default_branch = refs
        .get("refs/remotes/origin/HEAD")
        .or_else(|| {
            refs.iter()
                .find(|(name, (_, target, _))| {
                    name.starts_with("refs/remotes/")
                        && name.ends_with("/HEAD")
                        && !target.is_empty()
                })
                .map(|(_, entry)| entry)
        })
        .and_then(|(_, target, _)| {
            let (_, branch) = target.strip_prefix("refs/remotes/")?.split_once('/')?;
            let local = format!("refs/heads/{branch}");
            Some(if refs.contains_key(local.as_str()) {
                local
            } else {
                tracked.get(target).unwrap_or(target).to_string()
            })
        })
        .or_else(|| {
            let configured = git(checkout, &["config", "--get", "init.defaultBranch"]).ok();
            configured
                .as_deref()
                .and_then(|value| std::str::from_utf8(value).ok())
                .map(str::trim)
                .into_iter()
                .chain(["main", "master"])
                .map(|name| format!("refs/heads/{name}"))
                .find(|name| refs.contains_key(name.as_str()))
                .or_else(|| {
                    ["refs/remotes/origin/main", "refs/remotes/origin/master"]
                        .into_iter()
                        .find(|name| refs.contains_key(*name))
                        .map(str::to_owned)
                })
                .or_else(|| (branches.len() == 1).then(|| format!("refs/heads/{}", branches[0])))
        });
    let upstream_behind = current_branch
        .as_deref()
        .and_then(|branch| refs.get(branch))
        .zip(head_commit.as_deref())
        .and_then(|((_, _, upstream), head)| {
            let tip = refs.get(upstream).map_or(*upstream, |(tip, _, _)| *tip);
            if tip.is_empty() || tip == head {
                return None;
            }
            let range = format!("{head}..{tip}");
            let output = git(checkout, &["rev-list", "--count", &range, "--"]).ok()?;
            std::str::from_utf8(&output).ok()?.trim().parse().ok()
        })
        .unwrap_or_default();
    Ok(Revisions {
        branches,
        remote_branches: remote_branches.into_iter().map(|(_, name)| name).collect(),
        synced_remote_branches: synced_remote_branches
            .into_iter()
            .map(|(_, name)| name)
            .collect(),
        tags,
        default_branch,
        current_branch,
        has_head: head_commit.is_some(),
        head_commit,
        upstream_behind,
    })
}

pub(crate) fn worktree_head(checkout: &Path) -> (Option<String>, Option<String>) {
    let branch = git(checkout, &["symbolic-ref", "--quiet", "HEAD"])
        .ok()
        .map(|name| String::from_utf8_lossy(&name).trim_end_matches('\n').into());
    (branch, resolve_commit(checkout, "HEAD").ok())
}

pub(crate) fn resolve_commit(checkout: &Path, revision: &str) -> Result<String, String> {
    let output = git(
        checkout,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{revision}^{{commit}}"),
        ],
    )
    .map_err(|error| format!("Cannot resolve revision {revision:?}: {error}"))?;
    Ok(String::from_utf8_lossy(&output).trim_end().into())
}

pub(crate) fn resolve_tree(
    checkout: &Path,
    revision: &str,
    objects: Option<ObjectSource<'_>>,
) -> Result<String, String> {
    let output = git_with_objects(
        checkout,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{revision}^{{tree}}"),
        ],
        &[],
        objects,
    )?;
    Ok(String::from_utf8_lossy(&output).trim_end().into())
}

pub(crate) fn commit_base(checkout: &Path, commit: &str) -> Result<String, String> {
    let object = git(checkout, &["cat-file", "commit", commit])?;
    let parent = object
        .split(|&byte| byte == b'\n')
        .take_while(|line| !line.is_empty())
        .find_map(|line| line.strip_prefix(b"parent "));
    if let Some(parent) = parent {
        let parent = std::str::from_utf8(parent).map_err(|error| error.to_string())?;
        return resolve_commit(checkout, parent)
            .map_err(|error| format!("The commit's first parent is unavailable. {error}"));
    }

    let empty = git(checkout, &["hash-object", "-t", "tree", "--stdin"])?;
    Ok(String::from_utf8_lossy(&empty).trim_end().to_owned())
}

pub(crate) fn merge_base(checkout: &Path, base: &str, target: &str) -> Result<String, String> {
    let output = git(checkout, &["merge-base", base, target])
        .map_err(|error| format!("Cannot find a common ancestor: {error}"))?;
    Ok(String::from_utf8_lossy(&output).trim_end().into())
}

pub(crate) struct PullEntry {
    pub file: ChangedFile,
    before: Option<PatchVersion>,
    after: Option<PatchVersion>,
}

impl PullEntry {
    // Git only scores inexact renames between regular files.
    pub fn rename_blob(&self) -> Option<&str> {
        let version = match self.file.status {
            'A' => self.after.as_ref()?,
            'D' => self.before.as_ref()?,
            _ => return None,
        };
        matches!(version.mode.as_str(), "100644" | "100755").then_some(&version.object_id)
    }

    pub fn blobs(&self) -> impl Iterator<Item = &str> {
        self.blob_pair().into_iter().flatten()
    }

    pub fn blob_pair(&self) -> [Option<&str>; 2] {
        [&self.before, &self.after].map(|version| {
            version
                .as_ref()
                .filter(|version| version.mode != GITLINK_MODE)
                .map(|version| version.object_id.as_str())
        })
    }
}

// Exact renames can be detected from the tree alone. Gitlinks are commit
// references in another repository and must never be fetched as blobs.
pub(crate) fn pull_entries(
    directory: &Path,
    start: &str,
    end: &str,
    automatic: bool,
) -> Result<Vec<PullEntry>, String> {
    let args = [
        "diff",
        "--raw",
        "--no-abbrev",
        "--find-renames=100%",
        "--ignore-submodules=none",
        "-z",
        start,
        end,
        "--",
    ];
    run_git(
        directory,
        &args,
        &[],
        None,
        Some(ObjectSource::PullCache(None)),
        Stdio::null(),
        |stdout| {
            if !automatic {
                return read_pull_entries(stdout);
            }
            // Count all fields, including both paths of a rename. One extra
            // byte distinguishes an exact fit from a truncated last record.
            let mut input = stdout.take(GIT_OUTPUT_LIMIT as u64 + 1);
            let entries = read_pull_entries(&mut input);
            if input.limit() == 0 {
                return Err("The full Git path list needs an explicit download.".into());
            }
            entries
        },
        |_| &[],
    )
    .map(|(entries, _)| entries)
}

fn read_pull_entries(stdout: impl Read) -> Result<Vec<PullEntry>, String> {
    let mut input = BufReader::new(stdout);
    let mut field = |buffer: &mut Vec<u8>| -> Result<bool, String> {
        buffer.clear();
        let n = input
            .read_until(0, buffer)
            .map_err(|error| error.to_string())?;
        if n == 0 {
            return Ok(false);
        }
        if buffer.pop() != Some(0) || buffer.is_empty() {
            return Err("Incomplete Git tree comparison".into());
        }
        Ok(true)
    };
    let mut entries = Vec::new();
    let mut header = Vec::new();
    let mut names = [Vec::new(), Vec::new()];
    while field(&mut header)? {
        let mut names = names.iter_mut();
        let record = raw_record(&header, || {
            let name = names.next().ok_or("Missing Git path")?;
            if !field(name)? {
                return Err("Incomplete Git tree comparison".into());
            }
            Ok(name.as_slice())
        })?;
        let [old, new, before, after] = record.versions();
        entries.push(PullEntry {
            file: ChangedFile::new(
                record.status,
                record.path,
                record.previous_path,
                String::new(),
            ),
            before: version(old, before),
            after: version(new, after),
        });
    }
    Ok(entries)
}

// Recreate only the directories Git needs to traverse. mktree hashes the
// original names, modes and IDs without fetching any referenced objects.
pub(crate) fn write_pull_trees(
    directory: &Path,
    trees: &[Vec<crate::PullTreeEntry>; 2],
    roots: [&str; 2],
) -> Result<(), String> {
    use std::io::{Seek, Write};

    let directories = trees.each_ref().map(|tree| {
        tree.iter()
            .filter(|entry| entry.mode == "040000")
            .map(|entry| (entry.path.as_str(), entry.sha.as_str()))
            .collect::<BTreeMap<_, _>>()
    });
    let mut input = io::BufWriter::new(tempfile::tempfile_in(directory).map_err(index_error)?);
    let mut expected = Vec::new();
    for (side, tree) in trees.iter().enumerate() {
        let mut changed = BTreeMap::from([("", Vec::new())]);
        for (&path, &id) in &directories[side] {
            if directories[1 - side].get(path) != Some(&id) {
                changed.insert(path, Vec::new());
            }
        }
        for entry in tree {
            let (parent, name) = entry.path.rsplit_once('/').unwrap_or(("", &entry.path));
            if let Some(children) = changed.get_mut(parent) {
                children.push((name, entry));
            }
        }
        for (path, children) in changed {
            expected.push(if path.is_empty() {
                roots[side]
            } else {
                directories[side][path]
            });
            for (name, entry) in children {
                let kind = match entry.mode.as_str() {
                    "040000" => "tree",
                    "160000" => "commit",
                    "100644" | "100755" | "120000" => "blob",
                    _ => return Err("Invalid Git tree mode.".into()),
                };
                if name.is_empty()
                    || name.contains('\0')
                    || entry.sha.len() != 40
                    || !entry.sha.bytes().all(|byte| byte.is_ascii_hexdigit())
                {
                    return Err("Invalid Git tree entry.".into());
                }
                write!(input, "{} {kind} {}\t{name}\0", entry.mode, entry.sha)
                    .map_err(index_error)?;
            }
            input.write_all(&[0]).map_err(index_error)?;
        }
    }
    let mut input = input
        .into_inner()
        .map_err(|error| index_error(error.into_error()))?;
    input.rewind().map_err(index_error)?;
    run_git(
        directory,
        &["mktree", "--missing", "--batch", "-z"],
        &[],
        None,
        Some(ObjectSource::PullCache(None)),
        input.into(),
        |stdout| {
            let mut ids = BufReader::new(stdout).lines();
            for id in expected {
                if ids.next().transpose().map_err(index_error)?.as_deref() != Some(id) {
                    return Err("GitHub's tree listing does not match the pinned revision.".into());
                }
            }
            Ok(())
        },
        |_| &[],
    )
    .map(|_| ())
}

// Keep all available rename candidates in one diff without passing any
// repository paths on the command line. Only the bare review cache is written.
pub(crate) fn pull_patch_trees(
    directory: &Path,
    entries: &[PullEntry],
) -> Result<[String; 2], String> {
    use std::io::{Seek, Write};

    let source = Some(ObjectSource::PullCache(None));
    let tree = |before: bool| -> Result<String, String> {
        let scratch = tempfile::tempdir_in(directory).map_err(index_error)?;
        let index = scratch.path().join("index");
        let input = tempfile::tempfile_in(scratch.path()).map_err(index_error)?;
        let mut input = io::BufWriter::new(input);
        for entry in entries {
            let file = &entry.file;
            let (version, path) = if before {
                (
                    &entry.before,
                    file.previous_path_bytes()
                        .unwrap_or_else(|| file.path_bytes()),
                )
            } else {
                (&entry.after, file.path_bytes())
            };
            if let Some(version) = version {
                write!(input, "{} {}\t", version.mode, version.object_id)
                    .and_then(|_| input.write_all(path))
                    .and_then(|_| input.write_all(&[0]))
                    .map_err(index_error)?;
            }
        }
        let mut input = input
            .into_inner()
            .map_err(|error| index_error(error.into_error()))?;
        input.rewind().map_err(index_error)?;
        run_git(
            directory,
            &["update-index", "-z", "--index-info"],
            &[],
            Some(&index),
            source,
            input.into(),
            |_| Ok(()),
            |_| &[],
        )?;
        let (output, _) = git_with_storage(directory, &["write-tree"], &[], Some(&index), source)?;
        Ok(String::from_utf8_lossy(&output).trim_end().into())
    };
    Ok([tree(true)?, tree(false)?])
}

pub(crate) fn compare_commits(
    checkout: &Path,
    start: &str,
    end: &str,
    objects: Option<ObjectSource<'_>>,
    on_paths: impl FnOnce(Vec<String>),
) -> Result<Vec<ChangedFile>, String> {
    let mut args = vec!["diff", "--patch-with-raw", "-z", "--find-renames"];
    args.extend(PATCH_OPTIONS);
    args.extend([start, end, "--"]);
    let mut files = Vec::new();
    stream_patches(
        checkout,
        &args,
        &[],
        None,
        objects,
        &mut PatchStore::default(),
        Some(on_paths),
        |raw| {
            files.push(raw.file());
            Ok(())
        },
    )?;
    Ok(files)
}

fn index_error(error: io::Error) -> String {
    format!("Cannot prepare the Git index: {error}")
}

fn copy_index(index: &Path, candidate: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(index) {
        Ok(metadata) if metadata.is_file() => {
            fs::copy(index, candidate).map_err(index_error)?;
            Ok(true)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Ok(_) => Err("The Git index is not a regular file.".into()),
        Err(error) => Err(index_error(error)),
    }
}

pub(crate) fn store_worktree_blob(
    checkout: &Path,
    path: &OsStr,
    objects: &ReviewObjects,
) -> Result<String, String> {
    check_repository_filters(checkout)?;
    let output = git_with_objects(
        checkout,
        &["hash-object", "-w", "--"],
        &[path],
        Some(ObjectSource::Snapshot(objects)),
    )?;
    Ok(String::from_utf8_lossy(&output).trim_end().into())
}

pub(crate) fn snapshot_worktree(
    checkout: &Path,
    objects: &ReviewObjects,
) -> Result<String, String> {
    check_repository_filters(checkout)?;
    // Keep working-tree contents out of the project's object database and refs.
    fs::create_dir_all(&objects.directory)
        .map_err(|error| format!("Cannot store comparison objects: {error}"))?;
    let directory = worktree_directory(checkout)?;
    let scratch = tempfile::tempdir_in(&directory).map_err(index_error)?;
    let candidate = scratch.path().join("index");
    let hooks = format!("core.hooksPath={}", scratch.path().display());
    if !copy_index(&directory.join("index"), &candidate)? {
        git_with_storage(
            checkout,
            &["-c", &hooks, "read-tree", "HEAD"],
            &[],
            Some(&candidate),
            Some(ObjectSource::Snapshot(objects)),
        )?;
    }
    git_with_storage(
        checkout,
        &["-c", &hooks, "add", "--all", "--"],
        &[],
        Some(&candidate),
        Some(ObjectSource::Snapshot(objects)),
    )?;
    let (tree, _) = git_with_storage(
        checkout,
        &["-c", &hooks, "write-tree"],
        &[],
        Some(&candidate),
        Some(ObjectSource::Snapshot(objects)),
    )?;
    Ok(String::from_utf8_lossy(&tree).trim_end().into())
}

pub(crate) fn uncommitted_patches(checkout: &Path) -> Result<Vec<WorktreePatch>, String> {
    uncommitted_patches_for(checkout, &[])
}

pub(crate) fn uncommitted_patches_for(
    checkout: &Path,
    paths: &[&OsStr],
) -> Result<Vec<WorktreePatch>, String> {
    check_repository_filters(checkout)?;
    let unmerged = git_with_paths(
        checkout,
        &["--literal-pathspecs", "ls-files", "--unmerged", "-z", "--"],
        paths,
    )?;
    let mut conflicts = BTreeMap::<&[u8], Vec<&[u8]>>::new();
    for record in unmerged
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty())
    {
        let tab = record
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or("Unexpected output from Git ls-files --unmerged")?;
        conflicts
            .entry(&record[tab + 1..])
            .or_default()
            .push(&record[..tab]);
    }

    let mut patches = Vec::new();
    let mut store = PatchStore::default();
    for (side, option) in [
        (PatchSide::Staged, "--cached"),
        (PatchSide::Unstaged, "--ours"),
    ] {
        let mut args = vec![
            "--literal-pathspecs",
            "diff",
            option,
            "--diff-filter=u",
            "--find-renames",
            "--ita-invisible-in-index",
        ];
        args.extend(["--patch-with-raw", "-z", "--full-index", "--abbrev=64"]);
        args.extend(PATCH_OPTIONS);
        args.push("--");
        stream_patches(
            checkout,
            &args,
            paths,
            None,
            None,
            &mut store,
            None::<fn(Vec<String>)>,
            |raw| {
                if !conflicts.contains_key(raw.record.path) {
                    patches.push(raw.worktree_patch(side)?);
                }
                Ok(())
            },
        )?;
    }

    let untracked = git_with_paths(
        checkout,
        &[
            "--literal-pathspecs",
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
        ],
        paths,
    )?;
    // Put intent-to-add entries in a private index so Git can produce one
    // batch, even for thousands of untracked files. Never touch the real index.
    let mut untracked_paths = untracked
        .split_inclusive(|&byte| byte == 0)
        .filter(|path| !path.ends_with(b"/\0"))
        .peekable();
    if untracked_paths.peek().is_some() {
        let scratch = tempfile::tempdir().map_err(index_error)?;
        let index = scratch.path().join("index");
        let list = scratch.path().join("paths");
        {
            use std::io::Write;
            let mut out = io::BufWriter::new(fs::File::create(&list).map_err(index_error)?);
            for path in untracked_paths {
                out.write_all(path).map_err(index_error)?;
            }
            out.flush().map_err(index_error)?;
        }
        let hooks = format!("core.hooksPath={}", scratch.path().display());
        git_with_index(
            checkout,
            &[
                "-c",
                &hooks,
                "--literal-pathspecs",
                "add",
                "--intent-to-add",
                "--sparse",
                "--pathspec-file-nul",
                "--pathspec-from-file",
            ],
            &[list.as_os_str()],
            Some(&index),
        )?;
        let mut args = vec![
            "diff",
            "--ita-invisible-in-index",
            "--patch-with-raw",
            "-z",
            "--full-index",
            "--abbrev=64",
        ];
        args.extend(PATCH_OPTIONS);
        args.push("--");
        stream_patches(
            checkout,
            &args,
            &[],
            Some(&index),
            None,
            &mut store,
            None::<fn(Vec<String>)>,
            |raw| {
                patches.push(raw.worktree_patch(PatchSide::Unstaged)?);
                Ok(())
            },
        )?;
    }

    for (path, stages) in conflicts {
        let (stage, before) = conflict_version(&stages)?;
        let mut args = vec![
            "--literal-pathspecs",
            "diff",
            stage,
            "--diff-filter=u",
            "--patch",
            "--full-index",
        ];
        args.extend(PATCH_OPTIONS);
        args.push("--");
        let ((output, pages), _) = run_git(
            checkout,
            &args,
            &[os_path(path)?],
            None,
            None,
            Stdio::null(),
            |stdout| {
                store
                    .read(&mut BufReader::new(stdout), &mut Vec::new(), None)
                    .map_err(|error| error.to_string())
            },
            |_| &[],
        )?;
        let mut patch = WorktreePatch {
            file: ChangedFile::new(
                'U',
                path,
                None,
                if output.is_empty() {
                    "Unmerged path".into()
                } else {
                    String::from_utf8_lossy(&output).into()
                },
            ),
            side: PatchSide::Unstaged,
            fingerprint: String::new(),
            before: Some(before),
            after: None,
            reviewed: false,
        };
        patch.file.pages = pages;
        patch.fingerprint = fingerprint(&patch, &stages, &output)?;
        patches.push(patch);
    }
    Ok(patches)
}

// Git may invoke clean/process filters when comparing working files as well as staging.
fn check_repository_filters(checkout: &Path) -> Result<(), String> {
    check_repository_config(
        checkout,
        |key| {
            key.starts_with(b"filter.") && (key.ends_with(b".clean") || key.ends_with(b".process"))
        },
        "Diffest cannot review or stage changes with repository-local Git filters.",
    )
}

fn check_repository_config(
    checkout: &Path,
    reject: impl Fn(&[u8]) -> bool,
    message: &str,
) -> Result<(), String> {
    let config = git(
        checkout,
        &["config", "--includes", "--show-scope", "--null", "--list"],
    )?;
    let mut entries = config.split(|&byte| byte == 0);
    while let (Some(scope), Some(entry)) = (entries.next(), entries.next()) {
        let key = entry.split(|&byte| byte == b'\n').next().unwrap_or_default();
        if matches!(scope, b"local" | b"worktree") && reject(key) {
            return Err(message.into());
        }
    }
    Ok(())
}

fn conflict_version(stages: &[&[u8]]) -> Result<(&'static str, PatchVersion), String> {
    for (number, option) in [("2", "--ours"), ("3", "--theirs"), ("1", "--base")] {
        for header in stages {
            let header = std::str::from_utf8(header).map_err(|_| "Invalid Git index stage")?;
            let mut fields = header.split_whitespace();
            if let (Some(mode), Some(object_id), Some(stage)) =
                (fields.next(), fields.next(), fields.next())
                && stage == number
                && let Some(version) = version(mode, object_id)
            {
                return Ok((option, version));
            }
        }
    }
    Err("Git returned no usable conflict stage".into())
}

pub(crate) fn stage_reviewed_patch(
    checkout: &Path,
    directory: &Path,
    fingerprint: &str,
) -> Result<WorktreePatch, String> {
    let index = directory.join("index");
    let lock_path = directory.join("index.lock");
    let open_error = |error| format!("Cannot lock the Git index: {error}");
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&lock_path)
        .map_err(open_error)?;
    let lock = tempfile::TempPath::try_from_path(lock_path).map_err(open_error)?;

    let changed = "The unstaged patch changed. Review it again before staging.";
    let patch = uncommitted_patches(checkout)?
        .into_iter()
        .find(|patch| patch.side == PatchSide::Unstaged && patch.fingerprint == fingerprint)
        .ok_or(changed)?;
    if patch.file.status == 'U' {
        return Err("Resolve this conflict in Git before staging.".into());
    }
    if patch
        .after
        .as_ref()
        .is_some_and(|version| version.mode == GITLINK_MODE)
        && patch
            .file
            .patch
            .lines()
            .any(|line| line.starts_with("+Subproject commit ") && line.ends_with("-dirty"))
    {
        return Err("The submodule has worktree changes that cannot be staged here.".into());
    }

    // Git can read the worktree again during add. Stage in a copy and publish it
    // only if the resulting entries match the reviewed versions and paths.
    let scratch = tempfile::tempdir_in(directory).map_err(index_error)?;
    let candidate = scratch.path().join("index");
    copy_index(&index, &candidate)?;

    let list = ["ls-files", "--stage", "-z"];
    let original = git(checkout, &list)?;
    let path = patch.file.path_bytes();
    let previous = patch.file.previous_path_bytes();
    let paths = once(path)
        .chain(previous)
        .map(os_path)
        .collect::<Result<Vec<_>, _>>()?;
    check_repository_filters(checkout)?;
    git_with_index(
        checkout,
        &["--literal-pathspecs", "add", "--all", "--"],
        &paths,
        Some(&candidate),
    )?;

    let mut expected: Vec<_> = index_records(&original)
        .filter(|record| {
            let recorded_path = record.splitn(2, |byte| *byte == b'\t').nth(1);
            recorded_path != Some(path) && recorded_path != previous
        })
        .collect();
    let after = patch.after.as_ref().map(|version| {
        let mut record = format!("{} {} 0\t", version.mode, version.object_id).into_bytes();
        record.extend_from_slice(path);
        record
    });
    expected.extend(after.as_deref());
    expected.sort_unstable();

    let staged = git_with_index(checkout, &list, &[], Some(&candidate))?;
    let mut actual: Vec<_> = index_records(&staged).collect();
    actual.sort_unstable();
    if actual != expected {
        return Err(changed.into());
    }

    fs::rename(candidate, &lock).map_err(index_error)?;
    lock.persist(index)
        .map_err(|error| format!("Cannot write the Git index: {error}"))?;
    Ok(patch)
}

fn index_records(list: &[u8]) -> impl Iterator<Item = &[u8]> {
    list.split(|byte| *byte == 0)
        .filter(|record| !record.is_empty())
}

pub(crate) fn os_path(path: &[u8]) -> Result<&OsStr, String> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        Ok(OsStr::from_bytes(path))
    }
    #[cfg(not(unix))]
    {
        std::str::from_utf8(path)
            .map(OsStr::new)
            .map_err(|_| "Git worktree paths must be UTF-8 on this platform".into())
    }
}

pub(crate) fn display_path(path: &[u8]) -> String {
    let mut label = String::new();
    for chunk in path.utf8_chunks() {
        label.push_str(chunk.valid());
        for byte in chunk.invalid() {
            let _ = write!(label, "\\x{byte:02x}");
        }
    }
    label
}

fn fingerprint(patch: &WorktreePatch, extra: &[&[u8]], diff: &[u8]) -> Result<String, String> {
    let mut hash = Sha256::new();
    hash.update([patch.side as u8, patch.file.status as u8]);
    for field in [
        Some(patch.file.path_bytes()),
        patch.file.previous_path_bytes(),
    ] {
        hash.update(field.unwrap_or_default());
        hash.update([0]);
    }
    for version in [&patch.before, &patch.after] {
        // Conflict stage records already bind the mark to the index versions.
        if patch.file.status != 'U'
            && let Some(version) = version
        {
            hash.update(&version.mode);
            hash.update(&version.object_id);
        }
        hash.update([0]);
    }
    for field in extra {
        hash.update(field);
        hash.update([0]);
    }
    // Existing marks include Git's exact bytes, independent of how we store them.
    if let Some(pages) = &patch.file.pages {
        pages.hash_into(&mut hash)?;
    } else {
        hash.update(diff);
    }
    Ok(format!("{:x}", hash.finalize()))
}

struct RawRecord<'a> {
    header: &'a str,
    status: char,
    path: &'a [u8],
    previous_path: Option<&'a [u8]>,
}

impl<'a> RawRecord<'a> {
    fn versions(&self) -> [&'a str; 4] {
        let mut fields = self.header.trim_start_matches(':').split_whitespace();
        std::array::from_fn(|_| fields.next().unwrap_or_default())
    }
}

struct RawPatch<'a> {
    record: RawRecord<'a>,
    patch: &'a [u8],
    pages: Option<PatchPages>,
}

impl RawPatch<'_> {
    fn file(self) -> ChangedFile {
        let text = String::from_utf8_lossy(self.patch);
        let patch = if self.pages.is_some() {
            text.lines()
                .take_while(|line| !line.starts_with("@@ "))
                .filter(|line| line.starts_with("old mode ") || line.starts_with("new mode "))
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            text.into_owned()
        };
        let mut file = ChangedFile::new(
            self.record.status,
            self.record.path,
            self.record.previous_path,
            patch,
        );
        file.pages = self.pages;
        file
    }

    fn worktree_patch(self, side: PatchSide) -> Result<WorktreePatch, String> {
        let [old_mode, new_mode, old_id, new_id] = self.record.versions();
        let before = version(old_mode, old_id);
        let mut after_id = new_id;
        if new_mode != MISSING_MODE && new_id.bytes().all(|byte| byte == b'0') {
            // The raw record has no object ID for the working tree. A mode-only patch
            // omits the index line because its content stayed the same.
            after_id = self
                .patch
                .split(|byte| *byte == b'\n')
                .find_map(|line| {
                    let index = line.strip_prefix(b"index ")?;
                    let index = std::str::from_utf8(index).ok()?.split_whitespace().next()?;
                    let (_, id) = index.split_once("..")?;
                    id.bytes().any(|byte| byte != b'0').then_some(id)
                })
                .unwrap_or(old_id);
        }
        let after = version(new_mode, after_id);
        let diff = self.patch;
        let file = self.file();
        let mut patch = WorktreePatch {
            file,
            side,
            fingerprint: String::new(),
            before,
            after,
            reviewed: false,
        };
        patch.fingerprint = fingerprint(&patch, &[], diff)?;
        Ok(patch)
    }
}

fn version(mode: &str, object_id: &str) -> Option<PatchVersion> {
    (mode != MISSING_MODE).then(|| PatchVersion {
        mode: mode.into(),
        object_id: object_id.into(),
    })
}

fn raw_record<'a>(
    header: &'a [u8],
    mut next_path: impl FnMut() -> Result<&'a [u8], String>,
) -> Result<RawRecord<'a>, String> {
    let invalid = "Unexpected output from Git diff";
    let header = std::str::from_utf8(header).map_err(|_| invalid)?;
    let status = header
        .split_whitespace()
        .last()
        .and_then(|s| s.chars().next())
        .ok_or(invalid)?;
    let previous_path = matches!(status, 'R' | 'C')
        .then(&mut next_path)
        .transpose()?;
    Ok(RawRecord {
        header,
        status,
        previous_path,
        path: next_path()?,
    })
}

fn raw_records(records: &[u8]) -> Result<Vec<RawRecord<'_>>, String> {
    let mut fields = records.split(|&byte| byte == 0);
    let mut changes = Vec::new();
    while let Some(header) = fields.next() {
        changes.push(raw_record(header, || {
            fields.next().ok_or_else(|| "Missing Git path".into())
        })?);
    }
    Ok(changes)
}

fn stream_patches(
    checkout: &Path,
    args: &[&str],
    paths: &[&OsStr],
    index: Option<&Path>,
    objects: Option<ObjectSource<'_>>,
    store: &mut PatchStore,
    on_paths: Option<impl FnOnce(Vec<String>)>,
    mut emit: impl FnMut(RawPatch<'_>) -> Result<(), String>,
) -> Result<(), String> {
    run_git(
        checkout,
        args,
        paths,
        index,
        objects,
        Stdio::null(),
        |stdout| {
            let mut input = BufReader::new(stdout);
            // Git emits all NUL-separated raw records first, followed by one
            // unified patch per record (two for a type change).
            let mut records = Vec::new();
            let invalid = "Unexpected output from Git diff";
            loop {
                let start = records.len();
                let n = input
                    .read_until(0, &mut records)
                    .map_err(|e| e.to_string())?;
                if n == 0 && start == 0 {
                    return Ok(());
                }
                if records.last() != Some(&0) || n == 0 {
                    return Err(invalid.into());
                }
                if n == 1 {
                    records.truncate(start.checked_sub(1).ok_or(invalid)?);
                    break;
                }
            }
            let changes = raw_records(&records)?;
            if let Some(send) = on_paths {
                send(
                    changes
                        .iter()
                        .map(|change| display_path(change.path))
                        .collect(),
                );
            }
            let mut line = Vec::new();
            for record in changes {
                let (bytes, pages) = store
                    .read(
                        &mut input,
                        &mut line,
                        Some(if record.status == 'T' { 2 } else { 1 }),
                    )
                    .map_err(|error| error.to_string())?;
                emit(RawPatch {
                    record,
                    patch: &bytes,
                    pages,
                })?;
            }
            if !line.is_empty() {
                return Err(invalid.into());
            }
            Ok(())
        },
        |_| &[],
    )
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::git;
    use std::process::Command;

    #[test]
    fn pull_fetch_leaves_only_the_review_pages_after_temporary_objects_are_removed() {
        let remote = tempfile::tempdir().unwrap();
        let checkout = tempfile::tempdir().unwrap();
        for repo in [remote.path(), checkout.path()] {
            git(repo, &["init", "--quiet"]).unwrap();
        }
        git(remote.path(), &["config", "user.name", "Test"]).unwrap();
        git(remote.path(), &["config", "user.email", "test@example.org"]).unwrap();
        let commit = |message| {
            git(remote.path(), &["commit", "--allow-empty", "-m", message]).unwrap();
            super::resolve_commit(remote.path(), "HEAD").unwrap()
        };
        let base = commit("Base");
        std::fs::write(remote.path().join("notes"), "added\n".repeat(600)).unwrap();
        git(remote.path(), &["add", "notes"]).unwrap();
        let head = commit("Head");
        let path = checkout.path();
        let url = remote.path().to_str().unwrap();
        git(path, &["remote", "add", "origin", url]).unwrap();
        let (storage, objects) = crate::Application::temporary_review_objects(path).unwrap();
        super::fetch_pull_objects(path, "origin", 42, &[&base, &head], &objects).unwrap();
        let source = super::ObjectSource::Pull(Some(&objects));
        let files = super::compare_commits(path, &base, &head, Some(source), |_| {}).unwrap();
        storage.close().unwrap();
        assert!(super::resolve_commit(path, &head).is_err());
        assert!(super::resolve_commit(path, &base).is_err());
        assert!(!path.join(".git/FETCH_HEAD").exists());
        let pages = files[0].pages.as_ref().unwrap();
        assert!(pages.read(0).unwrap().text.contains("+added"));
    }

    #[test]
    fn paging_keeps_the_original_worktree_fingerprint() {
        let repo = tempfile::tempdir().unwrap();
        git(repo.path(), &["init", "--quiet"]).unwrap();
        std::fs::write(repo.path().join("some.txt"), "added\n".repeat(600)).unwrap();
        git(repo.path(), &["add", "some.txt"]).unwrap();
        let mut patch = super::uncommitted_patches(repo.path()).unwrap().remove(0);
        let pages = patch.file.pages.take().unwrap();
        let original: String = (0..pages.rows.len())
            .map(|page| pages.read(page).unwrap().text)
            .collect();
        assert_eq!(
            super::fingerprint(&patch, &[], original.as_bytes()).unwrap(),
            patch.fingerprint
        );
    }

    #[test]
    fn git_commands_disable_the_repository_fsmonitor_setting() {
        let repo = tempfile::tempdir().unwrap();
        for args in [&["init", "--quiet"][..], &["config", "core.fsmonitor", "true"]] {
            assert!(Command::new("git")
                .current_dir(repo.path())
                .args(args)
                .status()
                .unwrap()
                .success());
        }
        let configured = git(repo.path(), &["config", "--bool", "core.fsmonitor"]).unwrap();
        assert_eq!(configured, b"false\n");
    }
}
