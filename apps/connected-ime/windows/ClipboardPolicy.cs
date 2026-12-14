namespace CustomImeBridge
{
    // Microsoft registered formats; values are serialized Windows DWORDs.
    // https://learn.microsoft.com/windows/win32/dataxchg/clipboard-formats#cloud-clipboard-and-clipboard-history-formats
    internal static class ClipboardPolicy
    {
        public const string Exclude = "ExcludeClipboardContentFromMonitorProcessing";
        public const string History = "CanIncludeInClipboardHistory";
        public const string Cloud = "CanUploadToCloudClipboard";
        public static bool CanSync(bool excluded, uint? history, uint? cloud)
        {
            return !excluded && (!history.HasValue || history.Value != 0) && (!cloud.HasValue || cloud.Value != 0);
        }
    }

    internal sealed class ClipboardSequenceFilter
    {
        private uint? ownSequence;
        public void Reset() { ownSequence = null; }
        public void Remember(uint sequence) { ownSequence = sequence == 0 ? (uint?)null : sequence; }
        public bool IsOwnWrite(uint observed)
        {
            // Repeated notifications for our exact write stay suppressed. A new
            // sequence is a distinct copy even when its text happens to be identical.
            if (ownSequence.HasValue && ownSequence.Value == observed) return true;
            ownSequence = null;
            return false;
        }
    }
}
