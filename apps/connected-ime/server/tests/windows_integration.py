"""Run the actual Windows bridge self-test against the actual loopback broker."""
import argparse
import asyncio
import base64
import hashlib
from pathlib import Path
import secrets
import subprocess
import tempfile

from test_relay import make_certificate
from relay import RelayBroker, server_context


async def run(executable):
    with tempfile.TemporaryDirectory(prefix="ime-relay-windows-") as temporary:
        directory = Path(temporary)
        cert, key, pin = make_certificate(directory, "relay")
        raw_access = secrets.token_bytes(32)
        access = base64.urlsafe_b64encode(raw_access).rstrip(b"=").decode("ascii")
        broker = RelayBroker(server_context(cert, key), hashlib.sha256(raw_access).digest())
        _, port = await broker.start("127.0.0.1", 0)
        config = directory / "test-relay-config.txt"
        # The Windows test entrypoint explicitly overrides only the destination to
        # 127.0.0.1; this placeholder exercises production config validation.
        config.write_text(f"imebridge://relay?host=192.168.1.20&port={port}&fp={pin.hex()}&access={access}",
                          encoding="utf-8")
        try:
            process = await asyncio.create_subprocess_exec(str(executable), "--relay-config", str(config),
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            try:
                output, _ = await asyncio.wait_for(process.communicate(), 45)
            except BaseException:
                process.kill()
                await process.wait()
                raise
            # Reject accidental secret output rather than copying it to a log.
            if access.encode() in output:
                raise AssertionError("Windows test unexpectedly printed a credential")
            print(output.decode("utf-8", errors="replace"), end="")
            if process.returncode != 0:
                raise AssertionError(f"Windows integration exited {process.returncode}")
            if not broker.events["paired"] or not broker.events["forwarded_bytes"]:
                raise AssertionError("Windows did not use the real broker")
            print("REAL_BROKER_WINDOWS_PASS")
            print("paired_sessions=" + str(broker.events["paired"]))
            print("forwarded_bytes=" + str(broker.events["forwarded_bytes"]))
        finally:
            await broker.close()
            assert not broker.clients and not broker.rooms


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", type=Path, required=True)
    args = parser.parse_args()
    asyncio.run(run(args.exe))
