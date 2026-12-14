"""Bounded TLS-only byte relay for docs/relay-v1.md (Python 3.11+).

The relay authenticates its outer connection and never terminates the inner TLS.
Only fixed event codes and aggregate counters are logged; no incoming values.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
from collections import Counter, OrderedDict
from dataclasses import dataclass, field
import hashlib
import hmac
import ipaddress
import json
import logging
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import ssl
import time

LOG = logging.getLogger("imebridge.relay")
WAITING = b'{"v":1,"type":"waiting"}\n'
PAIRED = b'{"v":1,"type":"paired"}\n'
JOIN_LIMIT = 4096
CHUNK_SIZE = 16 * 1024


class JoinError(ValueError):
    """Intentionally carries no untrusted message text."""


def decode_access(value: str) -> bytes:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", value):
        raise JoinError()
    try:
        raw = base64.urlsafe_b64decode(value + "=")
    except (ValueError, TypeError):
        raise JoinError() from None
    if len(raw) != 32 or base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii") != value:
        raise JoinError()
    return raw


def load_access(path: str | Path) -> bytes:
    # A single final newline is accepted, not arbitrary whitespace or extra lines.
    value = Path(path).read_text(encoding="ascii")
    if value.endswith("\n"):
        value = value[:-1]
    return hashlib.sha256(decode_access(value)).digest()


def generate_access(path: str | Path) -> None:
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="ascii", newline="\n") as output:
        output.write(base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii") + "\n")


def export_client_config(host: str, port: int, cert: str | Path, access_file: str | Path,
                         output_file: str | Path) -> None:
    """Write the sensitive service URI to a new private file, never stdout."""
    if not 1 <= port <= 65535:
        raise ValueError("Invalid port")
    if re.fullmatch(r"[0-9.]+", host):
        address = ipaddress.IPv4Address(host)
        if (address.is_loopback or address.is_unspecified or address.is_link_local
                or address.is_multicast or address.is_reserved):
            raise ValueError("Invalid relay host")
    elif (len(host) > 253 or "." not in host or not host.isascii()
          or any(not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label)
                 for label in host.split("."))):
        raise ValueError("Invalid relay host")
    access = Path(access_file).read_text(encoding="ascii").removesuffix("\n")
    decode_access(access)
    pem = Path(cert).read_text(encoding="ascii")
    match = re.search(r"-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----", pem)
    if match is None:
        raise ValueError("No PEM certificate")
    fingerprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(match.group())).hexdigest()
    config = f"imebridge://relay?host={host.lower()}&port={port}&fp={fingerprint}&access={access}"
    descriptor = os.open(output_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="ascii") as output:
        output.write(config)


def _unique_object(items):
    result = {}
    for key, value in items:
        if key in result:
            raise JoinError()
        result[key] = value
    return result


def parse_join(line: bytes, access_digest: bytes) -> tuple[str, str]:
    if not line.endswith(b"\n") or len(line) > JOIN_LIMIT or line.startswith(b"\xef\xbb\xbf"):
        raise JoinError()
    try:
        obj = json.loads(line.decode("utf-8"), object_pairs_hook=_unique_object,
                         parse_constant=lambda _: (_ for _ in ()).throw(JoinError()))
    except (ValueError, UnicodeError, RecursionError):
        raise JoinError() from None
    if not isinstance(obj, dict) or set(obj) != {"v", "type", "role", "access", "room"}:
        raise JoinError()
    if type(obj["v"]) is not int or obj["v"] != 1 or obj["type"] != "join":
        raise JoinError()
    if obj["role"] not in ("host", "phone"):
        raise JoinError()
    if not isinstance(obj["room"], str) or not re.fullmatch(r"[0-9a-f]{64}", obj["room"]):
        raise JoinError()
    supplied = hashlib.sha256(decode_access(obj["access"])).digest()
    if not hmac.compare_digest(supplied, access_digest):
        raise JoinError()
    return obj["room"], obj["role"]


@dataclass(frozen=True)
class Limits:
    max_rooms: int = 32
    max_connections: int = 64
    max_pending_per_ip: int = 8
    connections_per_minute: int = 30
    max_rate_entries: int = 4096
    handshake_seconds: float = 10.0
    join_seconds: float = 10.0
    wait_seconds: float = 120.0
    idle_seconds: float = 180.0
    write_seconds: float = 10.0
    close_seconds: float = 2.0

    def __post_init__(self):
        if any(value <= 0 for value in vars(self).values()):
            raise ValueError("All limits must be positive")


@dataclass(eq=False)
class Peer:
    raw: socket.socket
    ip: str
    paired: asyncio.Future
    done: asyncio.Future
    reader: asyncio.StreamReader | None = None
    writer: asyncio.StreamWriter | None = None
    waiter: asyncio.Task | None = None
    room: Room | None = None
    role: str | None = None
    waiting_sent: bool = False
    pending: bool = True
    closed: bool = False


@dataclass(eq=False)
class Room:
    key: str
    peers: dict[str, Peer] = field(default_factory=dict)
    task: asyncio.Task | None = None
    closed: bool = False


def server_context(cert: str | Path, key: str | Path) -> ssl.SSLContext:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(str(cert), str(key))
    return context


class RelayBroker:
    def __init__(self, context: ssl.SSLContext, access_digest: bytes, limits: Limits = Limits()):
        if len(access_digest) != 32:
            raise ValueError("A configured access-key digest is required")
        self.context, self.access_digest, self.limits = context, access_digest, limits
        self.rooms: dict[str, Room] = {}
        self.clients: dict[Peer, asyncio.Task] = {}
        self.pending_by_ip = Counter()
        self.events = Counter()
        self.rates = OrderedDict()
        self._listener = None
        self._accept_task = None
        self._room_tasks = set()
        self._closing = False
        self.address = None

    def event(self, code: str) -> None:
        self.events[code] += 1
        # Never log IPs, room IDs, keys, raw exceptions, or forwarded bytes.
        if code != "forwarded_bytes":
            LOG.info("event=%s count=%d", code, self.events[code])

    def _admit(self, ip: str) -> bool:
        now = time.monotonic()
        while self.rates and next(iter(self.rates.values()))[0] <= now - 60:
            self.rates.popitem(last=False)
        bucket = self.rates.get(ip)
        if bucket is None:
            if len(self.rates) >= self.limits.max_rate_entries:
                self.event("rate_table_full")
                return False
            bucket = [now, 0]
            self.rates[ip] = bucket
        bucket[1] += 1
        if bucket[1] > self.limits.connections_per_minute:
            self.event("rate_limit")
            return False
        if len(self.clients) >= self.limits.max_connections:
            self.event("connection_limit")
            return False
        if self.pending_by_ip[ip] >= self.limits.max_pending_per_ip:
            self.event("pending_limit")
            return False
        return True

    async def start(self, host: str = "127.0.0.1", port: int = 0):
        if self._listener is not None:
            raise RuntimeError("Already started")
        self._closing = False
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            if os.name != "nt":
                listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            listener.setblocking(False)
            listener.bind((host, port))
            listener.listen(min(self.limits.max_connections, 128))
        except BaseException:
            listener.close()
            raise
        self._listener = listener
        self.address = listener.getsockname()
        self._accept_task = asyncio.create_task(self._accept_loop(), name="relay-accept")
        self.event("started")
        return self.address

    async def _accept_loop(self):
        loop = asyncio.get_running_loop()
        while not self._closing:
            try:
                raw, address = await loop.sock_accept(self._listener)
            except (OSError, asyncio.CancelledError):
                if not self._closing:
                    self.event("accept_stopped")
                return
            raw.setblocking(False)
            raw.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            ip = address[0]
            # Admission occurs before TLS, covering slow/incomplete handshakes.
            if not self._admit(ip):
                raw.close()
                continue
            peer = Peer(raw, ip, loop.create_future(), loop.create_future())
            self.pending_by_ip[ip] += 1
            self.clients[peer] = asyncio.create_task(self._handle(peer), name="relay-client")

    async def _send(self, peer: Peer, data: bytes):
        if peer.closed or peer.writer is None:
            raise ConnectionError()
        peer.writer.write(data)
        await asyncio.wait_for(peer.writer.drain(), self.limits.write_seconds)

    async def _handle(self, peer: Peer):
        try:
            loop = asyncio.get_running_loop()
            reader = asyncio.StreamReader(limit=JOIN_LIMIT)
            protocol = asyncio.StreamReaderProtocol(reader)
            transport, _ = await loop.connect_accepted_socket(
                lambda: protocol, peer.raw, ssl=self.context,
                ssl_handshake_timeout=self.limits.handshake_seconds,
                ssl_shutdown_timeout=self.limits.close_seconds)
            transport.set_write_buffer_limits(high=64 * 1024, low=16 * 1024)
            peer.reader = reader
            peer.writer = asyncio.StreamWriter(transport, protocol, reader, loop)
            line = await asyncio.wait_for(reader.readuntil(b"\n"), self.limits.join_seconds)
            room_key, role = parse_join(line, self.access_digest)
            room = self.rooms.get(room_key)
            if room is None:
                if len(self.rooms) >= self.limits.max_rooms:
                    self.event("room_limit")
                    return
                room = Room(room_key)
                self.rooms[room_key] = room
            if role in room.peers:
                self.event("duplicate_role")
                return
            peer.room, peer.role = room, role
            room.peers[role] = peer
            peer.waiter = asyncio.create_task(self._watch_waiting(peer), name="relay-waiting-peer")
            await self._send(peer, WAITING)
            peer.waiting_sent = True
            if len(room.peers) == 2 and all(p.waiting_sent for p in room.peers.values()) and room.task is None:
                room.task = asyncio.create_task(self._forward_room(room), name="relay-room")
                self._room_tasks.add(room.task)
                room.task.add_done_callback(self._room_tasks.discard)
            if not await asyncio.wait_for(asyncio.shield(peer.paired), self.limits.wait_seconds):
                return
            await peer.done
        except asyncio.CancelledError:
            pass
        except (JoinError, UnicodeError, ValueError, asyncio.LimitOverrunError):
            self.event("invalid_join")
        except asyncio.TimeoutError:
            self.event("connection_timeout")
        except (OSError, ssl.SSLError, asyncio.IncompleteReadError, ConnectionError):
            self.event("connection_closed")
        except Exception:
            # Fixed event only; caller input and SSL errors must not leak to logs.
            self.event("internal_error")
        finally:
            if peer.room is not None:
                self._close_room(peer.room)
            self._close_peer(peer)
            if peer.waiter is not None:
                await asyncio.gather(peer.waiter, return_exceptions=True)
            if peer.writer is not None:
                try:
                    await asyncio.wait_for(peer.writer.wait_closed(), self.limits.close_seconds)
                except (OSError, asyncio.TimeoutError, asyncio.CancelledError):
                    pass
            self.clients.pop(peer, None)

    async def _watch_waiting(self, peer: Peer):
        try:
            data = await peer.reader.read(1)
            self.event("early_data" if data else "waiting_peer_closed")
            self._close_room(peer.room)
        except asyncio.CancelledError:
            pass
        except (OSError, ssl.SSLError):
            self._close_room(peer.room)

    def _release_pending(self, peer: Peer):
        if peer.pending:
            peer.pending = False
            self.pending_by_ip[peer.ip] -= 1
            if self.pending_by_ip[peer.ip] <= 0:
                self.pending_by_ip.pop(peer.ip, None)

    def _close_peer(self, peer: Peer):
        if peer.closed:
            return
        peer.closed = True
        self._release_pending(peer)
        if peer.waiter is not None and peer.waiter is not asyncio.current_task():
            peer.waiter.cancel()
        if not peer.paired.done():
            peer.paired.set_result(False)
        if not peer.done.done():
            peer.done.set_result(None)
        if peer.writer is not None:
            peer.writer.close()
        else:
            peer.raw.close()

    def _close_room(self, room: Room | None):
        if room is None or room.closed:
            return
        room.closed = True
        # Object identity prevents old tasks removing a reconnected room.
        if self.rooms.get(room.key) is room:
            self.rooms.pop(room.key, None)
        for peer in tuple(room.peers.values()):
            self._close_peer(peer)
        if room.task is not None and room.task is not asyncio.current_task():
            room.task.cancel()

    async def _pump(self, source: Peer, destination: Peer):
        while not self._closing:
            data = await asyncio.wait_for(source.reader.read(CHUNK_SIZE), self.limits.idle_seconds)
            if not data:
                return
            await self._send(destination, data)
            self.events["forwarded_bytes"] += len(data)

    async def _forward_room(self, room: Room):
        pumps = []
        try:
            peers = list(room.peers.values())
            # Stop the EOF monitors before paired: clients can immediately send TLS.
            for peer in peers:
                peer.waiter.cancel()
            await asyncio.gather(*(p.waiter for p in peers), return_exceptions=True)
            if room.closed:
                return
            await asyncio.gather(*(self._send(peer, PAIRED) for peer in peers))
            if room.closed:
                return
            for peer in peers:
                self._release_pending(peer)
                if not peer.paired.done():
                    peer.paired.set_result(True)
            self.event("paired")
            pumps = [asyncio.create_task(self._pump(peers[0], peers[1])),
                     asyncio.create_task(self._pump(peers[1], peers[0]))]
            completed, _ = await asyncio.wait(pumps, return_when=asyncio.FIRST_COMPLETED)
            for task in completed:
                task.result()
        except asyncio.CancelledError:
            pass
        except asyncio.TimeoutError:
            self.event("relay_timeout")
        except (OSError, ssl.SSLError, ConnectionError):
            self.event("relay_closed")
        except Exception:
            self.event("internal_error")
        finally:
            for task in pumps:
                task.cancel()
            if pumps:
                await asyncio.gather(*pumps, return_exceptions=True)
            self._close_room(room)

    async def close(self):
        self._closing = True
        if self._accept_task is not None:
            self._accept_task.cancel()
            # Windows IOCP must cancel AcceptEx while its listener handle is valid.
            await asyncio.gather(self._accept_task, return_exceptions=True)
        if self._listener is not None:
            self._listener.close()
            self._listener = None
        for room in list(self.rooms.values()):
            self._close_room(room)
        tasks = list(self.clients.values()) + list(self._room_tasks)
        for peer in list(self.clients):
            self._close_peer(peer)
        for task in tasks:
            task.cancel()
        if self._accept_task is not None:
            tasks.append(self._accept_task)
        await asyncio.gather(*tasks, return_exceptions=True)
        self.clients.clear()
        self.rooms.clear()
        self.pending_by_ip.clear()
        self.event("stopped")


async def _serve(args):
    context = server_context(args.cert, args.key)
    broker = RelayBroker(context, load_access(args.access_file), Limits(
        max_rooms=args.max_rooms, max_connections=args.max_connections,
        max_pending_per_ip=args.max_pending_per_ip,
        connections_per_minute=args.connections_per_minute))
    await broker.start(args.bind, args.port)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for name in ("SIGINT", "SIGTERM"):
        if hasattr(signal, name):
            try:
                loop.add_signal_handler(getattr(signal, name), stop.set)
            except (NotImplementedError, RuntimeError):
                pass
    try:
        await stop.wait()
    finally:
        await broker.close()


def main(argv=None):
    parser = argparse.ArgumentParser(description="TLS-only IME relay; no clipboard storage")
    commands = parser.add_subparsers(dest="command", required=True)
    generate = commands.add_parser("generate-access", help="Create a new secret file without printing it")
    generate.add_argument("--file", required=True)
    export = commands.add_parser("export-config", help="Write the private Windows service URI to a new file")
    export.add_argument("--host", required=True)
    export.add_argument("--port", type=int, default=443)
    export.add_argument("--cert", required=True)
    export.add_argument("--access-file", required=True)
    export.add_argument("--file", required=True)
    serve = commands.add_parser("serve", help="Run a configured TLS relay")
    serve.add_argument("--cert", required=True)
    serve.add_argument("--key", required=True)
    serve.add_argument("--access-file", required=True)
    serve.add_argument("--bind", default="127.0.0.1", help="Explicit public bind required for deployment")
    serve.add_argument("--port", type=int, default=443)
    serve.add_argument("--max-rooms", type=int, default=32)
    serve.add_argument("--max-connections", type=int, default=64)
    serve.add_argument("--max-pending-per-ip", type=int, default=8)
    serve.add_argument("--connections-per-minute", type=int, default=30)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    try:
        if args.command == "generate-access":
            generate_access(args.file)
            print("Access-key file created; keep it private.")
        elif args.command == "export-config":
            export_client_config(args.host, args.port, args.cert, args.access_file, args.file)
            print("Private client configuration file created; keep it private.")
        else:
            if not 1 <= args.port <= 65535:
                raise ValueError("Invalid port")
            asyncio.run(_serve(args))
    except KeyboardInterrupt:
        return 0
    except (OSError, ValueError, ssl.SSLError):
        LOG.error("event=configuration_or_startup_failed")
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
