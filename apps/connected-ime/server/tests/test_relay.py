"""Loopback-only tests. cryptography is used solely for ephemeral certificates."""
import asyncio
import base64
from dataclasses import replace
import datetime
import hashlib
import json
from pathlib import Path
import secrets
import socket
import ssl
import sys
import tempfile
import unittest

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from relay import (RelayBroker, Limits, WAITING, PAIRED, JoinError, parse_join,
                   server_context, generate_access, load_access, decode_access, export_client_config)


def make_certificate(directory, stem):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "relay-loopback-test")])
    now = datetime.datetime.now(datetime.timezone.utc)
    certificate = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
                   .public_key(key.public_key()).serial_number(x509.random_serial_number())
                   .not_valid_before(now - datetime.timedelta(minutes=1))
                   .not_valid_after(now + datetime.timedelta(days=1))
                   .sign(key, hashes.SHA256()))
    cert_path, key_path = directory / (stem + ".pem"), directory / (stem + "-key.pem")
    cert_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM,
                        serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return cert_path, key_path, certificate.fingerprint(hashes.SHA256())


def client_context():
    # Tests pin exact ephemeral DER fingerprints immediately after TLS negotiation.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.maximum_version = ssl.TLSVersion.TLSv1_2
    return context


class InnerTLS:
    """Test-only standard OpenSSL MemoryBIO driver over the outer TLS stream."""
    def __init__(self, reader, writer, context, server=False, pin=None):
        self.reader, self.writer, self.pin = reader, writer, pin
        self.incoming, self.outgoing = ssl.MemoryBIO(), ssl.MemoryBIO()
        self.tls = context.wrap_bio(self.incoming, self.outgoing, server_side=server,
                                   server_hostname=None if server else "test-inner")

    async def flush(self):
        while self.outgoing.pending:
            self.writer.write(self.outgoing.read(16384))
            await self.writer.drain()

    async def feed(self):
        await self.flush()
        data = await self.reader.read(16384)
        if not data:
            raise EOFError()
        self.incoming.write(data)

    async def handshake(self):
        while True:
            try:
                self.tls.do_handshake()
                await self.flush()
                if self.pin is not None:
                    actual = hashlib.sha256(self.tls.getpeercert(binary_form=True)).digest()
                    if actual != self.pin:
                        raise ssl.SSLError("test pin mismatch")
                return
            except ssl.SSLWantReadError:
                await self.feed()
            except ssl.SSLWantWriteError:
                await self.flush()

    async def send(self, data):
        while data:
            try:
                data = data[self.tls.write(data):]
                await self.flush()
            except ssl.SSLWantReadError:
                await self.feed()
            except ssl.SSLWantWriteError:
                await self.flush()

    async def receive_exactly(self, count):
        result = bytearray()
        while len(result) < count:
            try:
                result.extend(self.tls.read(count - len(result)))
            except ssl.SSLWantReadError:
                await self.feed()
        return bytes(result)


class CapturingBroker(RelayBroker):
    """Captures inner records in test memory only; production broker never does."""
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.captured = bytearray()

    async def _pump(self, source, destination):
        original = source.reader
        captured = self.captured
        class ReadObserver:
            async def read(self, count):
                data = await original.read(count)
                captured.extend(data)
                return data
        source.reader = ReadObserver()
        await super()._pump(source, destination)


class RelayTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="ime-relay-tests-")
        cls.directory = Path(cls.temp.name)
        cls.cert, cls.key, cls.pin = make_certificate(cls.directory, "outer")
        cls.inner_cert, cls.inner_key, cls.inner_pin = make_certificate(cls.directory, "inner")

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    async def asyncSetUp(self):
        self.loop_errors = []
        asyncio.get_running_loop().set_exception_handler(lambda loop, context: self.loop_errors.append(context))
        self.access = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")
        self.digest = hashlib.sha256(decode_access(self.access)).digest()
        self.room = hashlib.sha256(b"test room").hexdigest()
        self.limits = Limits(handshake_seconds=1.0, join_seconds=1.0, wait_seconds=1.0,
                             idle_seconds=1.0, write_seconds=1.0, close_seconds=0.2,
                             connections_per_minute=100)
        self.writers = []
        self.broker = None
        await self.start_broker()

    async def start_broker(self, limits=None):
        if self.broker is not None:
            await self.broker.close()
        self.broker = CapturingBroker(server_context(self.cert, self.key), self.digest,
                                     limits or self.limits)
        self.address = await self.broker.start("127.0.0.1", 0)

    async def asyncTearDown(self):
        for writer in self.writers:
            writer.close()
        await self.broker.close()
        for writer in self.writers:
            try:
                await asyncio.wait_for(writer.wait_closed(), 0.5)
            except (OSError, asyncio.TimeoutError):
                pass
        self.assertEqual(len(self.broker.rooms), 0)
        self.assertEqual(len(self.broker.clients), 0)
        self.assertEqual(dict(self.broker.pending_by_ip), {})
        self.assertEqual(self.broker.events["internal_error"], 0)
        self.assertEqual(self.loop_errors, [])

    async def connect(self, pin=None):
        reader, writer = await asyncio.open_connection(*self.address, ssl=client_context(),
                                                        server_hostname="loopback-test")
        self.writers.append(writer)
        actual = hashlib.sha256(writer.get_extra_info("ssl_object").getpeercert(True)).digest()
        if actual != (self.pin if pin is None else pin):
            writer.close()
            raise ssl.SSLError("test relay pin mismatch")
        return reader, writer

    def frame(self, role="host", room=None, **updates):
        value = dict(v=1, type="join", role=role, access=self.access, room=room or self.room)
        value.update(updates)
        return json.dumps(value, separators=(",", ":")).encode() + b"\n"

    async def join(self, role="host", room=None):
        reader, writer = await self.connect()
        writer.write(self.frame(role, room))
        await writer.drain()
        self.assertEqual(await reader.readline(), WAITING)
        return reader, writer

    async def pair(self):
        host, phone = await self.join("host"), await self.join("phone")
        self.assertEqual(await host[0].readline(), PAIRED)
        self.assertEqual(await phone[0].readline(), PAIRED)
        return host, phone

    async def eventually(self, predicate, seconds=1.0):
        deadline = asyncio.get_running_loop().time() + seconds
        while not predicate():
            if asyncio.get_running_loop().time() > deadline:
                self.fail("State did not settle before deadline")
            await asyncio.sleep(0.01)

    async def test_inner_tls_unicode_and_ciphertext_only(self):
        host, phone = await self.pair()
        host_tls = InnerTLS(*host, server_context(self.inner_cert, self.inner_key), server=True)
        phone_tls = InnerTLS(*phone, client_context(), pin=self.inner_pin)
        await asyncio.wait_for(asyncio.gather(host_tls.handshake(), phone_tls.handshake()), 3)
        for sender, receiver, value in (
            (phone_tls, host_tls, "手机复制 → Windows：中文与 emoji 🌿"),
            (host_tls, phone_tls, "Windows复制 → 手机：双向确认 ✓"),
            (phone_tls, host_tls, "长文本测试" * 4000),
        ):
            data = value.encode("utf-8")
            await sender.send(data)
            self.assertEqual(await asyncio.wait_for(receiver.receive_exactly(len(data)), 3), data)
            self.assertNotIn(data, bytes(self.broker.captured))
        self.assertGreater(self.broker.events["forwarded_bytes"], 60000)

    async def test_wrong_relay_pin_sends_no_join(self):
        with self.assertRaises(ssl.SSLError):
            await self.connect(pin=bytes(32))
        await self.eventually(lambda: not self.broker.clients)
        self.assertEqual(self.broker.rooms, {})

    async def test_wrong_inner_pin_rejected(self):
        host, phone = await self.pair()
        server = InnerTLS(*host, server_context(self.inner_cert, self.inner_key), server=True)
        client = InnerTLS(*phone, client_context(), pin=bytes(32))
        results = await asyncio.wait_for(asyncio.gather(server.handshake(), client.handshake(),
                                                       return_exceptions=True), 3)
        self.assertIsInstance(results[1], ssl.SSLError)

    async def test_fragmented_join_and_immediate_binary(self):
        host_reader, host_writer = await self.connect()
        frame = self.frame()
        for offset in range(0, len(frame), 3):
            host_writer.write(frame[offset:offset+3])
            await host_writer.drain()
        self.assertEqual(await host_reader.readline(), WAITING)
        phone_reader, phone_writer = await self.join("phone")
        self.assertEqual(await phone_reader.readline(), PAIRED)
        payload = b"\x16\x03\x03\x00\x05abc\x00\xff"
        phone_writer.write(payload)
        await phone_writer.drain()
        self.assertEqual(await host_reader.readline(), PAIRED)
        self.assertEqual(await host_reader.readexactly(len(payload)), payload)

    async def test_duplicate_role_does_not_replace_waiter(self):
        original = await self.join("host")
        reader, writer = await self.connect()
        writer.write(self.frame("host"))
        await writer.drain()
        self.assertEqual(await reader.read(), b"")
        phone = await self.join("phone")
        self.assertEqual(await original[0].readline(), PAIRED)
        self.assertEqual(await phone[0].readline(), PAIRED)
        self.assertEqual(self.broker.events["duplicate_role"], 1)

    async def test_invalid_frames_fail_closed_and_never_echo(self):
        frames = [
            self.frame(access=base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode()),
            self.frame(v=True), self.frame(extra="secret-marker"), self.frame(role="other"),
            self.frame(room="A" * 64), self.frame(access=self.access + "="),
            b"\xef\xbb\xbf" + self.frame(), b"\xff\n",
            self.frame().replace(b'"v":1', b'"v":1,"v":1'),
            b"x" * 4096 + b"\n",
        ]
        with self.assertLogs("imebridge.relay", level="INFO") as captured:
            for frame in frames:
                reader, writer = await self.connect()
                writer.write(frame)
                await writer.drain()
                self.assertEqual(await asyncio.wait_for(reader.read(), 2), b"")
                await self.eventually(lambda: not self.broker.clients)
        log = "\n".join(captured.output)
        self.assertNotIn(self.access, log)
        self.assertNotIn(self.room, log)
        self.assertNotIn("secret-marker", log)

    async def test_waiting_disconnect_releases_room(self):
        _, writer = await self.join()
        writer.close()
        await self.eventually(lambda: not self.broker.rooms and not self.broker.clients)

    async def test_wait_timeout_releases_room(self):
        await self.start_broker(replace(self.limits, wait_seconds=0.08))
        reader, _ = await self.join()
        self.assertEqual(await asyncio.wait_for(reader.read(), 1), b"")
        await self.eventually(lambda: not self.broker.rooms)

    async def test_join_timeout_closes_connection(self):
        await self.start_broker(replace(self.limits, join_seconds=0.08))
        reader, _ = await self.connect()
        self.assertEqual(await asyncio.wait_for(reader.read(), 1), b"")
        await self.eventually(lambda: not self.broker.clients)

    async def test_idle_timeout_closes_both(self):
        await self.start_broker(replace(self.limits, idle_seconds=0.08))
        host, phone = await self.pair()
        self.assertEqual(await asyncio.wait_for(host[0].read(), 1), b"")
        self.assertEqual(await asyncio.wait_for(phone[0].read(), 1), b"")
        await self.eventually(lambda: not self.broker.rooms)

    async def test_disconnect_and_rejoin_never_replays_data(self):
        host, phone = await self.pair()
        host[1].write(b"old-value")
        await host[1].drain()
        self.assertEqual(await phone[0].readexactly(9), b"old-value")
        host[1].close()
        self.assertEqual(await asyncio.wait_for(phone[0].read(), 1), b"")
        await self.eventually(lambda: not self.broker.clients)
        new_host, new_phone = await self.pair()
        with self.assertRaises(asyncio.TimeoutError):
            await asyncio.wait_for(new_phone[0].read(1), 0.06)
        new_host[1].write(b"new-value")
        await new_host[1].drain()
        self.assertEqual(await new_phone[0].readexactly(9), b"new-value")

    async def test_room_and_per_ip_pending_limits(self):
        await self.start_broker(replace(self.limits, max_rooms=1, max_pending_per_ip=2))
        await self.join("host")
        reader, writer = await self.connect()
        writer.write(self.frame("host", room="1" * 64))
        await writer.drain()
        self.assertEqual(await reader.read(), b"")
        self.assertEqual(len(self.broker.rooms), 1)
        self.assertEqual(self.broker.events["room_limit"], 1)
        await self.start_broker(replace(self.limits, max_pending_per_ip=1))
        await self.join()
        raw = socket.socket()
        raw.setblocking(False)
        await asyncio.get_running_loop().sock_connect(raw, self.address)
        self.assertEqual(await asyncio.get_running_loop().sock_recv(raw, 1), b"")
        raw.close()
        self.assertEqual(self.broker.events["pending_limit"], 1)

    async def test_slow_handshake_counts_against_capacity(self):
        await self.start_broker(replace(self.limits, max_connections=1, handshake_seconds=0.15))
        loop = asyncio.get_running_loop()
        first, second = socket.socket(), socket.socket()
        for raw in (first, second):
            raw.setblocking(False)
        try:
            await loop.sock_connect(first, self.address)
            await self.eventually(lambda: len(self.broker.clients) == 1)
            await loop.sock_connect(second, self.address)
            self.assertEqual(await loop.sock_recv(second, 1), b"")
            self.assertEqual(self.broker.events["connection_limit"], 1)
            self.assertEqual(await asyncio.wait_for(loop.sock_recv(first, 1), 1), b"")
            await self.eventually(lambda: not self.broker.clients)
        finally:
            first.close()
            second.close()

    async def test_connection_frequency_limit(self):
        await self.start_broker(replace(self.limits, connections_per_minute=1))
        _, writer = await self.connect()
        writer.close()
        await self.eventually(lambda: not self.broker.clients)
        loop = asyncio.get_running_loop()
        raw = socket.socket()
        raw.setblocking(False)
        try:
            await loop.sock_connect(raw, self.address)
            self.assertEqual(await loop.sock_recv(raw, 1), b"")
        finally:
            raw.close()
        self.assertEqual(self.broker.events["rate_limit"], 1)

    async def test_stop_closes_all_connections(self):
        host, phone = await self.pair()
        await self.broker.close()
        self.assertEqual(await host[0].read(), b"")
        self.assertEqual(await phone[0].read(), b"")

    async def test_early_data_before_pairing_closes_room(self):
        reader, writer = await self.join()
        writer.write(b"\x16\x03\x03")
        await writer.drain()
        self.assertEqual(await asyncio.wait_for(reader.read(), 1), b"")
        await self.eventually(lambda: not self.broker.rooms)
        self.assertEqual(self.broker.events["early_data"], 1)

    async def test_slow_receiver_triggers_bounded_write_timeout(self):
        await self.start_broker(replace(self.limits, idle_seconds=4.0, write_seconds=0.1))
        host, phone = await self.pair()
        phone[1].transport.pause_reading()
        async def flood():
            try:
                for _ in range(4096):
                    host[1].write(b"z" * 16384)
                    await host[1].drain()
            except (OSError, ConnectionError):
                pass
        sender = asyncio.create_task(flood())
        try:
            try:
                self.assertEqual(await asyncio.wait_for(host[0].read(), 3), b"")
            except ConnectionResetError:
                # Windows can reset a TLS stream with an intentionally undrained
                # peer; either reset or orderly EOF is correct fail-closed behavior.
                pass
            self.assertEqual(self.broker.events["relay_timeout"], 1)
            await self.eventually(lambda: not self.broker.rooms)
        finally:
            sender.cancel()
            await asyncio.gather(sender, return_exceptions=True)
            phone[1].transport.resume_reading()


class ConfigurationTests(unittest.TestCase):
    def test_export_config_uses_certificate_pin_and_canonical_private_key(self):
        with tempfile.TemporaryDirectory(prefix="ime-config-test-") as temp:
            directory = Path(temp)
            cert, _, pin = make_certificate(directory, "outer")
            access, output = directory / "access.txt", directory / "client.txt"
            generate_access(access)
            export_client_config("Relay.Example.com", 443, cert, access, output)
            value = output.read_text(encoding="ascii")
            self.assertTrue(value.startswith("imebridge://relay?host=relay.example.com&port=443&fp="))
            self.assertIn("&fp=" + pin.hex(), value)
            self.assertTrue(value.endswith("&access=" + access.read_text().strip()))
            with self.assertRaises(FileExistsError):
                export_client_config("relay.example.com", 443, cert, access, output)
            for host in ("127.0.0.1", "0.0.0.0", "169.254.1.2", "224.1.2.3", "localhost",
                         "relay", "-relay.example.com", "relay.example.com.", "1.2.3.004", "[::1]"):
                with self.assertRaises(ValueError):
                    export_client_config(host, 443, cert, access, directory / "invalid.txt")

    def test_required_random_key_file_and_no_overwrite(self):
        with tempfile.TemporaryDirectory(prefix="ime-access-test-") as temp:
            path = Path(temp) / "access.txt"
            generate_access(path)
            self.assertEqual(len(load_access(path)), 32)
            with self.assertRaises(FileExistsError):
                generate_access(path)
            for invalid in ("", "default", "A" * 43 + "=", "A" * 43 + "\nmore"):
                path.write_text(invalid, encoding="ascii")
                with self.assertRaises(JoinError):
                    load_access(path)


if __name__ == "__main__":
    unittest.main(verbosity=2)
