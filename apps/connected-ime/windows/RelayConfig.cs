using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace CustomImeBridge
{
    public sealed class RelayConfig
    {
        public string Host { get; private set; }
        public int Port { get; private set; }
        public string Fingerprint { get; private set; }
        internal string Access { get; private set; }
        public static RelayConfig Parse(string value)
        {
            try
            {
                if (value == null || value.Length > 2048) throw new FormatException();
                value = value.Trim();
                if (!value.StartsWith("imebridge://relay?", StringComparison.Ordinal)) throw new FormatException();
                string query = value.Substring("imebridge://relay?".Length);
                var fields = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (string part in query.Split('&'))
                {
                    string[] pair = part.Split('=');
                    if (pair.Length != 2 || fields.ContainsKey(pair[0])) throw new FormatException();
                    fields.Add(pair[0], pair[1]);
                }
                if (fields.Count != 4 || !fields.ContainsKey("host") || !fields.ContainsKey("port") || !fields.ContainsKey("fp") || !fields.ContainsKey("access")) throw new FormatException();
                string host = fields["host"];
                if (!ValidHost(host) || !Regex.IsMatch(fields["port"], @"\A[1-9][0-9]{0,4}\z") || !Regex.IsMatch(fields["fp"], @"\A[0-9a-f]{64}\z") || !ValidKey(fields["access"])) throw new FormatException();
                int port = Int32.Parse(fields["port"]);
                if (port > 65535) throw new FormatException();
                return new RelayConfig { Host = host, Port = port, Fingerprint = fields["fp"], Access = fields["access"] };
            }
            catch { throw new FormatException("中继配置无效。请完整粘贴服务器生成的 imebridge://relay 配置。"); }
        }
        internal static bool ValidKey(string text)
        {
            if (text == null || !Regex.IsMatch(text, @"\A[A-Za-z0-9_-]{43}\z")) return false;
            try
            {
                byte[] bytes = Convert.FromBase64String(text.Replace('-', '+').Replace('_', '/') + "=");
                return bytes.Length == 32 && Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_') == text;
            }
            catch { return false; }
        }
        private static bool ValidHost(string host)
        {
            if (host == null || host.Length > 253) return false;
            if (host.Equals("localhost", StringComparison.OrdinalIgnoreCase) || host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase)) return false;
            if (Regex.IsMatch(host, @"\A[0-9.]+\z"))
            {
                string[] parts = host.Split('.');
                if (parts.Length != 4) return false;
                int[] octets = new int[4];
                for (int i = 0; i < 4; i++)
                    if (!Regex.IsMatch(parts[i], @"\A(0|[1-9][0-9]{0,2})\z") || !Int32.TryParse(parts[i], out octets[i]) || octets[i] > 255) return false;
                return octets[0] != 0 && octets[0] != 127 && octets[0] < 224 && !(octets[0] == 169 && octets[1] == 254);
            }
            if (host.IndexOf('.') < 0) return false;
            foreach (string label in host.Split('.'))
                if (label.Length < 1 || label.Length > 63 || !Regex.IsMatch(label, @"\A[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\z")) return false;
            return true;
        }
        internal static bool AllowedAddress(IPAddress address)
        {
            if (address.AddressFamily != AddressFamily.InterNetwork) return false;
            byte[] bytes = address.GetAddressBytes();
            return bytes[0] != 0 && bytes[0] != 127 && bytes[0] < 224 && !(bytes[0] == 169 && bytes[1] == 254);
        }
        internal string Encode() { return "imebridge://relay?host=" + Host + "&port=" + Port + "&fp=" + Fingerprint + "&access=" + Access; }
        public string PairingUri(Identity identity)
        {
            return "imebridge://pair?mode=relay&host=" + Host + "&port=" + Port + "&rfp=" + Fingerprint + "&access=" + Access + "&fp=" + identity.Fingerprint + "&token=" + identity.Token;
        }
        internal static string Room(string token)
        {
            using (var hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes("imebridge-relay-room-v1:" + token))).Replace("-", "").ToLowerInvariant();
        }
        public void Save(string path)
        {
            byte[] plaintext = Encoding.UTF8.GetBytes(Encode());
            byte[] ciphertext;
            try { ciphertext = ProtectedData.Protect(plaintext, null, DataProtectionScope.CurrentUser); }
            finally { Array.Clear(plaintext, 0, plaintext.Length); }
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string temporary = path + ".new";
            File.WriteAllBytes(temporary, ciphertext);
            if (File.Exists(path)) File.Replace(temporary, path, null); else File.Move(temporary, path);
        }
        public static RelayConfig Load(string path)
        {
            byte[] plaintext = ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser);
            try { return Parse(Encoding.UTF8.GetString(plaintext)); }
            finally { Array.Clear(plaintext, 0, plaintext.Length); }
        }
    }
}
