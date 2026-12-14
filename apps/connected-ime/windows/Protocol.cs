using System;
using System.Collections.Generic;
using System.IO;
using System.Globalization;
using System.Text;
using System.Web.Script.Serialization;

namespace CustomImeBridge
{
    public static class Protocol
    {
        public const int DefaultPort = 42179;
        public const int MaxLineBytes = 524288;
        public const int MaxTextBytes = 65536;
        public static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

        public static long NowMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }
        public static Dictionary<string, object> Message(string type)
        {
            return new Dictionary<string, object> { { "v", 1 }, { "type", type } };
        }
        public static string Encode(Dictionary<string, object> value)
        {
            return new JavaScriptSerializer { MaxJsonLength = MaxLineBytes, RecursionLimit = 16 }.Serialize(value);
        }
        public static Dictionary<string, object> Decode(string line)
        {
            var value = new FlatJsonReader(line).Read();
            if (Number(value, "v") != 1) throw new InvalidDataException("不支持的协议版本。");
            string type = String(value, "type");
            string[] expected;
            switch (type)
            {
                case "hello": expected = new string[] { "v", "type", "token", "device" }; break;
                case "ready": expected = new string[] { "v", "type", "device" }; break;
                case "clip": expected = new string[] { "v", "type", "id", "text", "sentAt" }; break;
                case "ack": expected = new string[] { "v", "type", "id" }; break;
                case "ping": case "pong": case "waiting": case "paired": expected = new string[] { "v", "type" }; break;
                case "join": expected = new string[] { "v", "type", "role", "access", "room" }; break;
                default: throw new InvalidDataException("未知消息类型。");
            }
            if (value.Count != expected.Length) throw new InvalidDataException("消息字段不匹配。");
            foreach (string field in expected) if (!value.ContainsKey(field)) throw new InvalidDataException("消息字段不匹配。");
            return value;
        }
        public static string String(Dictionary<string, object> data, string key)
        {
            object value;
            if (!data.TryGetValue(key, out value) || !(value is string)) throw new InvalidDataException("消息缺少文本字段。");
            return (string)value;
        }
        public static long Number(Dictionary<string, object> data, string key)
        {
            object value;
            if (!data.TryGetValue(key, out value) || !(value is int || value is long)) throw new InvalidDataException("消息缺少整数字段。");
            return Convert.ToInt64(value);
        }
        public static bool ValidText(string text)
        {
            if (string.IsNullOrWhiteSpace(text)) return false;
            try { return Utf8.GetByteCount(text) <= MaxTextBytes; }
            catch (EncoderFallbackException) { return false; }
        }
        public static bool IsPairingSecret(string text)
        {
            return text != null && text.IndexOf("imebridge://", StringComparison.OrdinalIgnoreCase) >= 0;
        }
        public static bool TokenEquals(string expected, string actual)
        {
            if (actual == null) actual = "";
            int difference = expected.Length ^ actual.Length;
            for (int i = 0; i < expected.Length; i++)
                difference |= expected[i] ^ (i < actual.Length ? actual[i] : 0);
            return difference == 0;
        }
        public static Dictionary<string, object> Clip(string text)
        {
            var value = Message("clip");
            value["id"] = Guid.NewGuid().ToString("D");
            value["text"] = text;
            value["sentAt"] = NowMs();
            return value;
        }
    }

    // Protocol messages are flat objects of strings and integers. Parsing this small
    // grammar rejects duplicate keys (including escaped aliases), trailing data and
    // JavaScriptSerializer's non-JSON extensions without adding a JSON dependency.
    internal sealed class FlatJsonReader
    {
        private readonly string input;
        private int position;
        public FlatJsonReader(string input) { this.input = input; }
        private void White() { while (position < input.Length && (input[position] == ' ' || input[position] == '\t' || input[position] == '\r' || input[position] == '\n')) position++; }
        private char Next() { if (position >= input.Length) throw new InvalidDataException("JSON 未完成。"); return input[position++]; }
        private void Expect(char value) { White(); if (Next() != value) throw new InvalidDataException("JSON 格式无效。"); }
        public Dictionary<string, object> Read()
        {
            if (input == null || input.Length > Protocol.MaxLineBytes) throw new InvalidDataException("JSON 超限。");
            var fields = new Dictionary<string, object>(StringComparer.Ordinal);
            Expect('{');
            while (true)
            {
                White();
                string name = ReadString();
                if (name.Length > 16 || fields.ContainsKey(name) || fields.Count >= 5) throw new InvalidDataException("JSON 字段重复或超限。");
                Expect(':'); White();
                object value = position < input.Length && input[position] == '"' ? (object)ReadString() : ReadInteger();
                fields.Add(name, value);
                White();
                char separator = Next();
                if (separator == '}') break;
                if (separator != ',') throw new InvalidDataException("JSON 分隔符无效。");
            }
            White();
            if (position != input.Length) throw new InvalidDataException("JSON 包含尾随数据。");
            return fields;
        }
        private string ReadString()
        {
            if (Next() != '"') throw new InvalidDataException("JSON 文本无效。");
            var text = new StringBuilder();
            while (true)
            {
                char value = Next();
                if (value == '"') return text.ToString();
                if (value < 32) throw new InvalidDataException("JSON 文本包含控制字符。");
                if (value != '\\') { text.Append(value); continue; }
                char escaped = Next();
                switch (escaped)
                {
                    case '"': case '\\': case '/': text.Append(escaped); break;
                    case 'b': text.Append('\b'); break;
                    case 'f': text.Append('\f'); break;
                    case 'n': text.Append('\n'); break;
                    case 'r': text.Append('\r'); break;
                    case 't': text.Append('\t'); break;
                    case 'u':
                        int code = 0;
                        for (int i = 0; i < 4; i++)
                        {
                            char digit = Next();
                            int number = digit >= '0' && digit <= '9' ? digit - '0' : digit >= 'a' && digit <= 'f' ? digit - 'a' + 10 : digit >= 'A' && digit <= 'F' ? digit - 'A' + 10 : -1;
                            if (number < 0) throw new InvalidDataException("JSON Unicode 转义无效。");
                            code = code * 16 + number;
                        }
                        text.Append((char)code);
                        break;
                    default: throw new InvalidDataException("JSON 转义无效。");
                }
            }
        }
        private long ReadInteger()
        {
            int start = position;
            if (position < input.Length && input[position] == '-') position++;
            char first = Next();
            if (first == '0') { }
            else if (first >= '1' && first <= '9') { while (position < input.Length && input[position] >= '0' && input[position] <= '9') position++; }
            else throw new InvalidDataException("JSON 整数无效。");
            long result;
            if (!Int64.TryParse(input.Substring(start, position - start), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out result)) throw new InvalidDataException("JSON 整数超限。");
            return result;
        }
    }

    // Read bytes before decoding so escaped JSON and multi-byte UTF-8 obey the wire limit.
    public sealed class BoundedLineReader
    {
        private readonly Stream stream;
        private readonly byte[] buffer = new byte[4096];
        private int offset, count;
        public BoundedLineReader(Stream stream) { this.stream = stream; }
        public string ReadLine()
        {
            using (var line = new MemoryStream())
            {
                while (true)
                {
                    if (offset == count)
                    {
                        count = stream.Read(buffer, 0, buffer.Length);
                        offset = 0;
                        if (count == 0)
                        {
                            if (line.Length == 0) return null;
                            throw new EndOfStreamException("消息未以换行结束。");
                        }
                    }
                    byte current = buffer[offset++];
                    if (current == 10) return Protocol.Utf8.GetString(line.ToArray());
                    if (line.Length >= Protocol.MaxLineBytes) throw new InvalidDataException("消息行超过大小限制。");
                    line.WriteByte(current);
                }
            }
        }
    }

    internal sealed class RecentIds
    {
        private readonly Dictionary<string, LinkedListNode<string>> seen = new Dictionary<string, LinkedListNode<string>>(StringComparer.OrdinalIgnoreCase);
        private readonly LinkedList<string> order = new LinkedList<string>();
        public bool Contains(string id)
        {
            LinkedListNode<string> node;
            if (!seen.TryGetValue(id, out node)) return false;
            order.Remove(node);
            order.AddLast(node);
            return true;
        }
        public void Add(string id)
        {
            if (Contains(id)) return;
            seen.Add(id, order.AddLast(id));
            if (order.Count > 128) { seen.Remove(order.First.Value); order.RemoveFirst(); }
        }
    }
}
