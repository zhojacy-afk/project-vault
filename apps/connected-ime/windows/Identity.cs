using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Web.Script.Serialization;

namespace CustomImeBridge
{
    public sealed class Identity : IDisposable
    {
        public X509Certificate2 Certificate { get; private set; }
        public string Token { get; private set; }
        public string Fingerprint
        {
            get
            {
                using (var hash = SHA256.Create())
                    return BitConverter.ToString(hash.ComputeHash(Certificate.RawData)).Replace("-", "").ToLowerInvariant();
            }
        }
        private Identity(X509Certificate2 certificate, string token) { Certificate = certificate; Token = token; }
        public static Identity Create()
        {
            using (RSA key = RSA.Create())
            {
                key.KeySize = 2048;
                var request = new CertificateRequest("CN=Custom IME Bridge", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
                request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
                request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.KeyEncipherment, true));
                var usages = new OidCollection();
                usages.Add(new Oid("1.3.6.1.5.5.7.3.1"));
                request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(usages, true));
                using (var generated = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(2)))
                {
                    // Framework Schannel cannot use EphemeralKeySet. UserKeySet without
                    // PersistKeySet imports a temporary key, removed with this certificate.
                    // No X509Store is opened and no certificate is installed in system trust.
                    var certificate = new X509Certificate2(generated.Export(X509ContentType.Pfx), "", X509KeyStorageFlags.UserKeySet | X509KeyStorageFlags.Exportable);
                    return new Identity(certificate, NewToken());
                }
            }
        }
        private static string NewToken()
        {
            var bytes = new byte[32];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(bytes);
            return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        }
        public void RotateToken() { Token = NewToken(); }
        public string PairingUri(string host, int port)
        {
            return "imebridge://pair?host=" + Uri.EscapeDataString(host) + "&port=" + port + "&fp=" + Fingerprint + "&token=" + Token;
        }
        public void Save(string path)
        {
            var data = new Dictionary<string, string> { { "pfx", Convert.ToBase64String(Certificate.Export(X509ContentType.Pfx)) }, { "token", Token } };
            byte[] plaintext = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(data));
            byte[] ciphertext;
            try { ciphertext = ProtectedData.Protect(plaintext, null, DataProtectionScope.CurrentUser); }
            finally { Array.Clear(plaintext, 0, plaintext.Length); }
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string temporary = path + ".new";
            File.WriteAllBytes(temporary, ciphertext);
            if (File.Exists(path)) File.Replace(temporary, path, null);
            else File.Move(temporary, path);
        }
        public static Identity LoadOrCreate(string path)
        {
            if (!File.Exists(path))
            {
                var created = Create();
                created.Save(path);
                return created;
            }
            byte[] plaintext = ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser);
            try
            {
                var data = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(plaintext));
                string token = data["token"];
                if (!RelayConfig.ValidKey(token)) throw new InvalidDataException("配对凭据无效。");
                var certificate = new X509Certificate2(Convert.FromBase64String(data["pfx"]), "", X509KeyStorageFlags.UserKeySet | X509KeyStorageFlags.Exportable);
                if (!certificate.HasPrivateKey || certificate.NotAfter.ToUniversalTime() <= DateTime.UtcNow)
                    throw new InvalidDataException("本地证书无效或过期，请关闭程序后移走 identity.dpapi 并重新配对。");
                return new Identity(certificate, token);
            }
            finally { Array.Clear(plaintext, 0, plaintext.Length); }
        }
        public void Dispose() { Certificate.Dispose(); }
    }
}
