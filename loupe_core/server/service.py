"""Keep Loupe's server running in the background on macOS, from login onward."""
import argparse
import os
import plistlib
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from loupe_core.paths import ROOT

LABEL = "io.github.jss367.loupe"
# The background server does not inherit the shell's environment, so settings that server.py reads are copied
# when the service is installed. HF_TOKEN is left out so the token is not written to a file; a login saved
# by `hf auth login` still works.
# S3 locations run the AWS CLI. launchd's own PATH leaves out Homebrew, where the CLI usually is, so PATH is
# copied too, with the settings that name an AWS profile, region, and files. The AWS access keys are left out,
# as HF_TOKEN is.
PASSED_ON = ("LOUPE_OVERSIGHT_WORK", "LOUPE_DATA_DIR", "LOUPE_CATALOG", "LOUPE_LOG", "LOUPE_RECENT", "HF_HOME", "HF_TOKEN_PATH", "PATH",
             "AWS_PROFILE", "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE")


def agent(python, root, port, log, environ):
    """The launchd job that starts server.py at login and restarts it when it stops."""
    return {
        "Label": LABEL,
        "ProgramArguments": [str(python), str(Path(root) / "server.py"), "--port", str(port)],
        "WorkingDirectory": str(root),
        "EnvironmentVariables": {"PYTHONUNBUFFERED": "1", **{k: environ[k] for k in PASSED_ON if environ.get(k)}},
        "RunAtLoad": True,
        "KeepAlive": True,
        "StandardOutPath": str(log),
        "StandardErrorPath": str(log),
    }


def launchctl(*args):
    return subprocess.run(["launchctl", *args], capture_output=True, text=True)


def target():
    return f"gui/{os.getuid()}/{LABEL}"


def stop():
    """Stop the service and wait until launchd has let go of it, so a new one can be started."""
    launchctl("bootout", target())
    for _ in range(50):
        if launchctl("print", target()).returncode:
            return
        time.sleep(0.1)
    sys.exit("The running Loupe service did not stop.")


def listening(port):
    with socket.socket() as probe:
        probe.settimeout(1)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def installed_port(plist):
    """The previous job's configured port, or None when no usable job file exists."""
    try:
        args = plistlib.loads(plist.read_bytes())["ProgramArguments"]
        return int(args[args.index("--port") + 1])
    except (OSError, plistlib.InvalidFileException, KeyError, ValueError, TypeError, IndexError, AttributeError):
        return None


def install(port, plist, log):
    if not 1 <= port <= 65535:
        sys.exit("The port must be between 1 and 65535.")
    job = plistlib.dumps(agent(sys.executable, ROOT, port, log, os.environ))
    occupied = f"Port {port} is already in use. Stop the server that is using it, or choose another port with --port."
    # The existing service may occupy its own port during a restart. An alternate
    # port must be available before removing the working job.
    if port != installed_port(plist) and listening(port):
        sys.exit(occupied)
    stop()
    if listening(port):
        sys.exit(occupied)
    plist.parent.mkdir(parents=True, exist_ok=True)
    log.parent.mkdir(parents=True, exist_ok=True)
    plist.write_bytes(job)
    started = launchctl("bootstrap", f"gui/{os.getuid()}", str(plist))
    if started.returncode:
        sys.exit(f"launchctl could not start the service: {started.stderr.strip()}")
    url = f"http://127.0.0.1:{port}"
    for _ in range(120):
        if answering(url):
            print(f"Open Loupe at {url}/oversight/overview. The service starts again at login. Its output goes to {log}.")
            return
        time.sleep(0.5)
    sys.exit(f"The service was installed, but {url} is not answering yet. See {log}.")


def answering(url):
    """Whether the Loupe server at url answers. It runs on this computer, so the request never goes through
    the proxy that http_proxy names."""
    try:
        urllib.request.build_opener(urllib.request.ProxyHandler({})).open(f"{url}/api/meta", timeout=2).close()
        return True
    except OSError:
        return False


def uninstall(plist):
    stop()
    plist.unlink(missing_ok=True)
    print("The Loupe service is stopped and removed.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    installer = commands.add_parser("install", help="Start the server now and at every login; run again to restart it")
    installer.add_argument("--port", type=int, default=8787)
    commands.add_parser("uninstall", help="Stop the server and remove the service")
    args = parser.parse_args()
    if sys.platform != "darwin":
        sys.exit("The background service uses launchd, which only macOS has.")
    plist = Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"
    if args.command == "install":
        install(args.port, plist, Path.home() / "Library/Logs/Loupe.log")
    else:
        uninstall(plist)


if __name__ == "__main__":
    main()
