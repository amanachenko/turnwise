// mic-watch: reports which apps are using the microphone, from Windows' privacy consent store
// (HKCU\...\CapabilityAccessManager\ConsentStore\microphone), each time that changes. Turnwise runs it while
// it runs; it waits for registry change notifications, so it costs nothing in between.
// It also reports Windows' audio sessions when asked (from 0.4.3): which apps have a stream running on which
// microphone or output, and the default devices, so Turnwise can time the devices the meeting app uses. From 1.0.4
// Turnwise asks all along: a meeting app's microphone stream starts a meeting too, since after a Windows update
// (build 26300) the consent store stopped noting microphone use.
//
// During a meeting in Teams, Chrome or Edge it also reports that app's window titles (from 1.0.3), which tell
// back-to-back meetings in the same app apart (src/core/meeting-titles.ts).
//
// Input (one command per line):
//   sessions on              start reporting audio sessions: one report at once, then each change (a new stream,
//                            a stream starting or stopping, a device change: within about 0.3 s)
//   sessions off             stop (the default)
//   windows exe exe...       report the titles of these exes' windows (file names, any case): one report at once,
//                            then each change, read every second; "windows" alone stops (the default)
// It quits when its standard input closes (Turnwise went away).
//
// Output (UTF-8, one line per change, the first one at start):
//   mic<TAB>key<TAB>key...   subkeys with LastUsedTimeStart set and LastUsedTimeStop 0, sorted; "mic" alone if none
//   error<TAB>message        reading failed; it tries again in 5 s
//   audio<TAB>{json}         while sessions are on: {"defaultRender", "defaultCapture", "communicationsCapture":
//                            a device or null, "sessions": [{"flow": "render"|"capture", "device", "pid", "exes":
//                            [the process's exe path, its parent's, ...]}]}, running streams only. A device is
//                            {"id", "name", "formFactor", "container"}: the name is PKEY_Device_FriendlyName, as
//                            Chromium labels its inputs; formFactor is Windows' EndpointFormFactor (1 speakers,
//                            3 headphones, 5 headset, 9 a display's speakers...); container is the physical device
//                            (PKEY_Device_ContainerId, "{...}"), shared by a headset's mic and earphones. The last two
//                            are left out when Windows doesn't say.
//   audio-error<TAB>message  reading the sessions failed; it tries again at the next read
//   windows<TAB>[json]       while windows are asked for: [{"exe": the file name, lowercase, "title"}] for each
//                            visible window of those exes with a title (minimized and other desktops' too), sorted
//
// Built with the .NET Framework's csc.exe by scripts/build-helper.mts (C# 5, no SDK needed).

using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

[assembly: AssemblyTitle("Turnwise mic watch")]
[assembly: AssemblyProduct("Turnwise")]

static class MicWatch
{
    const string Root = @"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
    const uint REG_NOTIFY_CHANGE_NAME = 0x1;
    const uint REG_NOTIFY_CHANGE_LAST_SET = 0x4;
    const uint REG_NOTIFY_THREAD_AGNOSTIC = 0x10000000;
    /** Re-read now and then even without a notification. */
    const int SafetyMs = 30000;
    /** Let a burst of writes (start time, then stop time) settle before reading. */
    const int SettleMs = 150;

    static readonly object OutLock = new object();

    [DllImport("advapi32.dll")]
    static extern int RegNotifyChangeKeyValue(SafeRegistryHandle key, bool watchSubtree, uint filter, SafeWaitHandle evt, bool asynchronous);

    /** Writes one line; the consent-store loop and the session reader share the output. */
    public static void Emit(string line)
    {
        lock (OutLock)
        {
            Console.Out.WriteLine(line);
            Console.Out.Flush();
        }
    }

    static int Main()
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        Thread stdin = new Thread(ReadCommands);
        stdin.IsBackground = true;
        stdin.Start();
        AudioSessions.Start();
        MeetingWindows.Start();

        string last = null;
        using (AutoResetEvent changed = new AutoResetEvent(false))
        {
            while (true)
            {
                try
                {
                    using (RegistryKey key = Registry.CurrentUser.OpenSubKey(Root))
                    {
                        if (key != null)
                        {
                            // Register before reading, so a change in between still wakes us.
                            RegNotifyChangeKeyValue(key.Handle, true, REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET | REG_NOTIFY_THREAD_AGNOSTIC, changed.SafeWaitHandle, true);
                        }
                        string now = "mic" + (key == null ? "" : Read(key));
                        if (now != last)
                        {
                            Emit(now);
                            last = now;
                        }
                        changed.WaitOne(SafetyMs);
                    }
                    Thread.Sleep(SettleMs);
                }
                catch (Exception e)
                {
                    Emit("error\t" + OneLine(e.Message));
                    last = null;
                    Thread.Sleep(5000);
                }
            }
        }
    }

    public static string OneLine(string s)
    {
        return s.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ');
    }

    static void ReadCommands()
    {
        try
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                string cmd = line.Trim();
                if (cmd == "sessions on") AudioSessions.Watch(true);
                else if (cmd == "sessions off") AudioSessions.Watch(false);
                else if (cmd == "windows" || cmd.StartsWith("windows "))
                    MeetingWindows.Watch(cmd.Substring(7).Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries));
            }
        }
        catch (Exception) { }
        Environment.Exit(0);
    }

    static string Read(RegistryKey root)
    {
        List<string> active = new List<string>();
        foreach (string name in root.GetSubKeyNames())
        {
            using (RegistryKey sub = root.OpenSubKey(name))
            {
                if (sub == null) continue;
                if (name == "NonPackaged")
                {
                    foreach (string exe in sub.GetSubKeyNames())
                    {
                        using (RegistryKey k = sub.OpenSubKey(exe))
                        {
                            if (k != null && InUse(k)) active.Add(@"NonPackaged\" + exe);
                        }
                    }
                }
                else if (InUse(sub))
                {
                    active.Add(name);
                }
            }
        }
        active.Sort(StringComparer.Ordinal);
        StringBuilder line = new StringBuilder();
        foreach (string k in active) line.Append('\t').Append(k);
        return line.ToString();
    }

    /** Same rule as parseConsentStore in src/core/meeting-apps.ts: started, and no stop time. */
    static bool InUse(RegistryKey k)
    {
        object start = k.GetValue("LastUsedTimeStart");
        object stop = k.GetValue("LastUsedTimeStop");
        return start is long && (long)start != 0 && (stop == null || (stop is long && (long)stop == 0));
    }
}

/**
 * Windows' audio sessions (Core Audio): for each active microphone and output, the streams running on it and the
 * process behind each, read when Windows reports a change while Turnwise asks for them, and reported when the
 * result changed. Nothing runs while they are off. src/core/meeting-devices.ts decides from the report.
 */
public static class AudioSessions
{
    /**
     * Reads are woken by Windows' notices: a new stream (a session notification), a stream starting or stopping
     * (session events), a device coming, going or becoming the default (endpoint notifications). This is only a
     * safety net in case one was missed. A read costs a few ms of CPU; polling every 2 s cost 0.3–0.5 % of a core.
     */
    const int PollMs = 15000;
    /** After a new stream is announced, wait this long for it to start before reading. */
    const int SettleMs = 250;
    /** How far up the process chain to name exes (Teams' streams come from msedgewebview2.exe, two levels down). */
    const int ChainDepth = 6;

    static readonly AutoResetEvent Wake = new AutoResetEvent(false);
    static volatile bool on;
    static volatile bool poked;
    /** pid → its exe chain, while sessions are on (cleared when they go off). Checked against the creation time. */
    static readonly Dictionary<int, KeyValuePair<long, string[]>> Chains = new Dictionary<int, KeyValuePair<long, string[]>>();
    /** Sessions stay on for days now (from 1.0.4): past this many processes the cache starts over. */
    const int MaxChains = 500;

    public static void Start()
    {
        Thread t = new Thread(Run);
        t.IsBackground = true;
        t.SetApartmentState(ApartmentState.MTA);
        t.Start();
    }

    public static void Watch(bool value)
    {
        on = value;
        Wake.Set();
    }

    /** A session notification: a new stream was set up somewhere. */
    public static void Poke()
    {
        poked = true;
        Wake.Set();
    }

    static void Run()
    {
        string last = null;
        while (true)
        {
            Wake.WaitOne(on ? PollMs : Timeout.Infinite);
            if (!on)
            {
                last = null;
                Release();
                Chains.Clear();
                continue;
            }
            if (poked)
            {
                poked = false;
                Thread.Sleep(SettleMs);
            }
            if (Chains.Count > MaxChains) Chains.Clear();
            try
            {
                string now = Report();
                if (now != last && on)
                {
                    MicWatch.Emit("audio\t" + now);
                    last = now;
                }
            }
            catch (Exception e)
            {
                MicWatch.Emit("audio-error\t" + MicWatch.OneLine(e.Message));
                last = null;
                Release();
            }
        }
    }

    // ---- Core Audio ----

    const int eRender = 0;
    const int eCapture = 1;
    const int eConsole = 0;
    const int eCommunications = 2;
    const int DEVICE_STATE_ACTIVE = 1;
    const int CLSCTX_ALL = 23;
    const int AudioSessionStateActive = 1;

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
        [PreserveSig] int RegisterEndpointNotificationCallback(IMMNotificationClient client);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IMMNotificationClient client);
    }

    [ComImport, Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IMMNotificationClient
    {
        [PreserveSig] int OnDeviceStateChanged([MarshalAs(UnmanagedType.LPWStr)] string id, int state);
        [PreserveSig] int OnDeviceAdded([MarshalAs(UnmanagedType.LPWStr)] string id);
        [PreserveSig] int OnDeviceRemoved([MarshalAs(UnmanagedType.LPWStr)] string id);
        [PreserveSig] int OnDefaultDeviceChanged(int flow, int role, [MarshalAs(UnmanagedType.LPWStr)] string id);
        [PreserveSig] int OnPropertyValueChanged([MarshalAs(UnmanagedType.LPWStr)] string id, PropertyKey key);
    }

    /** Marks the device list and the defaults for a new read when Windows reports a change (not property changes). */
    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class DevicesChanged : IMMNotificationClient
    {
        public int OnDeviceStateChanged(string id, int state) { DevicesDirty(); return 0; }
        public int OnDeviceAdded(string id) { DevicesDirty(); return 0; }
        public int OnDeviceRemoved(string id) { DevicesDirty(); return 0; }
        public int OnDefaultDeviceChanged(int flow, int role, string id) { DevicesDirty(); return 0; }
        public int OnPropertyValueChanged(string id, PropertyKey key) { return 0; }
    }

    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int Item(int index, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out int state);
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PropertyKey
    {
        public Guid fmtid;
        public int pid;
    }

    /** PROPVARIANT, as large as the real one (24 bytes on x64) so the callee can't write past it. */
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct PropVariant
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pointer;
        [FieldOffset(8)] public uint ui4;
    }

    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetAt(int index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
    }

    [ComImport, Guid("641DD20B-4D41-49CC-ABA3-174B9477BB08"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioSessionNotification
    {
        [PreserveSig] int OnSessionCreated(IntPtr newSession);
    }

    /** Wakes the reader when a stream is set up (called on a thread of Windows' audio service client). */
    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class SessionCreated : IAudioSessionNotification
    {
        public int OnSessionCreated(IntPtr newSession)
        {
            Poke();
            return 0;
        }
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2
    {
        [PreserveSig] int GetAudioSessionControl(IntPtr guid, int flags, out IntPtr control);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr guid, int flags, out IntPtr volume);
        [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
        [PreserveSig] int RegisterSessionNotification(IAudioSessionNotification notification);
        [PreserveSig] int UnregisterSessionNotification(IAudioSessionNotification notification);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
    }

    [ComImport, Guid("24918ACC-64B3-37C1-8CA9-74A66E9957A8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioSessionEvents
    {
        [PreserveSig] int OnDisplayNameChanged(IntPtr name, IntPtr context);
        [PreserveSig] int OnIconPathChanged(IntPtr path, IntPtr context);
        [PreserveSig] int OnSimpleVolumeChanged(float volume, int mute, IntPtr context);
        [PreserveSig] int OnChannelVolumeChanged(uint count, IntPtr volumes, uint changed, IntPtr context);
        [PreserveSig] int OnGroupingParamChanged(IntPtr grouping, IntPtr context);
        [PreserveSig] int OnStateChanged(int state);
        [PreserveSig] int OnSessionDisconnected(int reason);
    }

    /** Wakes the reader when a stream starts, stops or goes away; volume and name changes don't. */
    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class SessionChanged : IAudioSessionEvents
    {
        public int OnDisplayNameChanged(IntPtr name, IntPtr context) { return 0; }
        public int OnIconPathChanged(IntPtr path, IntPtr context) { return 0; }
        public int OnSimpleVolumeChanged(float volume, int mute, IntPtr context) { return 0; }
        public int OnChannelVolumeChanged(uint count, IntPtr volumes, uint changed, IntPtr context) { return 0; }
        public int OnGroupingParamChanged(IntPtr grouping, IntPtr context) { return 0; }
        public int OnStateChanged(int state) { Poke(); return 0; }
        public int OnSessionDisconnected(int reason) { Poke(); return 0; }
    }

    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2
    {
        [PreserveSig] int GetState(out int state);
        [PreserveSig] int GetDisplayName(out IntPtr name);
        [PreserveSig] int SetDisplayName(IntPtr name, IntPtr context);
        [PreserveSig] int GetIconPath(out IntPtr path);
        [PreserveSig] int SetIconPath(IntPtr path, IntPtr context);
        [PreserveSig] int GetGroupingParam(out Guid grouping);
        [PreserveSig] int SetGroupingParam(IntPtr grouping, IntPtr context);
        [PreserveSig] int RegisterAudioSessionNotification(IAudioSessionEvents client);
        [PreserveSig] int UnregisterAudioSessionNotification(IAudioSessionEvents client);
        [PreserveSig] int GetSessionIdentifier(out IntPtr id);
        [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
        [PreserveSig] int GetProcessId(out uint pid);
        [PreserveSig] int IsSystemSoundsSession();
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorCom { }

    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PropVariant value);

    /** PKEY_Device_FriendlyName: "Microphone Array (Contoso(R) Audio)". */
    static PropertyKey FriendlyName = new PropertyKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
    /** PKEY_AudioEndpoint_FormFactor: EndpointFormFactor, e.g. 1 speakers, 3 headphones, 5 headset. */
    static PropertyKey FormFactor = new PropertyKey { fmtid = new Guid("1da5d803-d492-4edd-8c23-e0c0ffee7f0e"), pid = 0 };
    /** PKEY_Device_ContainerId: the physical device the endpoint belongs to. */
    static PropertyKey ContainerId = new PropertyKey { fmtid = new Guid("8c7ed206-3f8a-4827-b3ab-ae9e1faefc6c"), pid = 2 };
    const ushort VT_UI4 = 19;
    const ushort VT_LPWSTR = 31;
    const ushort VT_CLSID = 72;

    struct Session
    {
        public string Flow;
        public string DeviceId;
        public string DeviceJson;
        public int Pid;
    }

    /** An active endpoint, kept between reads: activating its session manager is most of a read's cost. */
    sealed class Endpoint
    {
        public string Flow;
        public string Json;
        public IAudioSessionManager2 Manager;
    }

    static IMMDeviceEnumerator enumerator;
    static readonly Dictionary<string, Endpoint> Endpoints = new Dictionary<string, Endpoint>();
    /** Endpoints as the report gives them, by id (defaults too); they don't change while a device stays. */
    static readonly Dictionary<string, string> Devices = new Dictionary<string, string>();
    static readonly SessionCreated Notification = new SessionCreated();
    static readonly DevicesChanged DeviceNotification = new DevicesChanged();
    static readonly SessionChanged SessionEvents = new SessionChanged();
    /** Sessions with SessionEvents registered: kept (not released) until they're gone or sessions go off. */
    static readonly HashSet<object> Watched = new HashSet<object>();
    /**
     * The device list and the defaults are read again only when Windows reports a change (listing the devices and
     * reading the defaults is two thirds of a read's cost), and every ResyncMs in case a report was missed.
     */
    static volatile bool devicesDirty = true;
    const int ResyncMs = 30000;
    static int lastSync;
    static string defaultsJson;

    static void DevicesDirty()
    {
        devicesDirty = true;
        Poke();
    }

    /** Lets go of everything (sessions off, or a read failed). */
    static void Release()
    {
        foreach (object so in Watched) Unwatch(so);
        Watched.Clear();
        foreach (Endpoint e in Endpoints.Values)
        {
            try
            {
                e.Manager.UnregisterSessionNotification(Notification);
                Marshal.ReleaseComObject(e.Manager);
            }
            catch (Exception) { }
        }
        Endpoints.Clear();
        Devices.Clear();
        defaultsJson = null;
        devicesDirty = true;
        if (enumerator != null)
        {
            try
            {
                enumerator.UnregisterEndpointNotificationCallback(DeviceNotification);
                Marshal.ReleaseComObject(enumerator);
            }
            catch (Exception) { }
            enumerator = null;
        }
    }

    static string Report()
    {
        if (enumerator == null)
        {
            enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
            enumerator.RegisterEndpointNotificationCallback(DeviceNotification);
            devicesDirty = true;
        }
        if (devicesDirty || defaultsJson == null || unchecked(Environment.TickCount - lastSync) >= ResyncMs)
        {
            devicesDirty = false;
            lastSync = Environment.TickCount;
            Sync(eRender, "render");
            Sync(eCapture, "capture");
            defaultsJson = "\"defaultRender\":" + Default(eRender, eConsole) +
                ",\"defaultCapture\":" + Default(eCapture, eConsole) +
                ",\"communicationsCapture\":" + Default(eCapture, eCommunications);
        }
        StringBuilder json = new StringBuilder("{");
        json.Append(defaultsJson);
        List<Session> sessions = new List<Session>();
        HashSet<object> seen = new HashSet<object>();
        foreach (KeyValuePair<string, Endpoint> e in Endpoints) Collect(e.Key, e.Value, sessions, seen);
        List<object> gone = new List<object>();
        foreach (object so in Watched) if (!seen.Contains(so)) gone.Add(so);
        foreach (object so in gone)
        {
            Watched.Remove(so);
            Unwatch(so);
        }
        sessions.Sort(delegate (Session a, Session b)
        {
            int c = string.CompareOrdinal(a.Flow, b.Flow);
            if (c == 0) c = string.CompareOrdinal(a.DeviceId, b.DeviceId);
            return c != 0 ? c : a.Pid.CompareTo(b.Pid);
        });
        Dictionary<int, int> parents = null;
        json.Append(",\"sessions\":[");
        bool first = true;
        HashSet<string> listed = new HashSet<string>();
        foreach (Session s in sessions)
        {
            // A process can hold several streams on one device; one entry each.
            if (!listed.Add(s.Flow + "|" + s.DeviceId + "|" + s.Pid)) continue;
            string[] exes = Chain(s.Pid, ref parents);
            if (exes.Length == 0) continue;
            if (!first) json.Append(',');
            first = false;
            json.Append("{\"flow\":").Append(Str(s.Flow));
            json.Append(",\"device\":").Append(s.DeviceJson);
            json.Append(",\"pid\":").Append(s.Pid).Append(",\"exes\":[");
            for (int i = 0; i < exes.Length; i++)
            {
                if (i > 0) json.Append(',');
                json.Append(Str(exes[i]));
            }
            json.Append("]}");
        }
        json.Append("]}");
        return json.ToString();
    }

    /** Keeps a session manager for each active endpoint of `flow`: new ones are set up, gone ones let go. */
    static void Sync(int flow, string flowName)
    {
        IMMDeviceCollection devices;
        if (enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, out devices) != 0 || devices == null) return;
        HashSet<string> present = new HashSet<string>();
        try
        {
            int n;
            devices.GetCount(out n);
            for (int i = 0; i < n; i++)
            {
                IMMDevice d;
                if (devices.Item(i, out d) != 0 || d == null) continue;
                try
                {
                    string id;
                    if (d.GetId(out id) != 0 || id == null) continue;
                    present.Add(id);
                    if (Endpoints.ContainsKey(id)) continue;
                    Guid iid = typeof(IAudioSessionManager2).GUID;
                    object o;
                    if (d.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out o) != 0 || o == null) continue;
                    Endpoint e = new Endpoint();
                    e.Flow = flowName;
                    e.Json = DeviceOf(id, d);
                    e.Manager = (IAudioSessionManager2)o;
                    // Enumerate once before registering, as Windows expects; the notification then also keeps this
                    // manager's later enumerations up to date with new streams.
                    IAudioSessionEnumerator list;
                    if (e.Manager.GetSessionEnumerator(out list) == 0 && list != null) Marshal.ReleaseComObject(list);
                    e.Manager.RegisterSessionNotification(Notification);
                    Endpoints[id] = e;
                }
                finally
                {
                    Marshal.ReleaseComObject(d);
                }
            }
        }
        finally
        {
            Marshal.ReleaseComObject(devices);
        }
        List<string> gone = new List<string>();
        foreach (KeyValuePair<string, Endpoint> e in Endpoints)
        {
            if (e.Value.Flow == flowName && !present.Contains(e.Key)) gone.Add(e.Key);
        }
        foreach (string id in gone)
        {
            Endpoint e = Endpoints[id];
            Endpoints.Remove(id);
            try
            {
                e.Manager.UnregisterSessionNotification(Notification);
                Marshal.ReleaseComObject(e.Manager);
            }
            catch (Exception) { }
        }
    }

    static string Default(int flow, int role)
    {
        IMMDevice d;
        if (enumerator.GetDefaultAudioEndpoint(flow, role, out d) != 0 || d == null) return "null";
        try
        {
            string id;
            if (d.GetId(out id) != 0 || id == null) return "null";
            return DeviceOf(id, d);
        }
        finally
        {
            Marshal.ReleaseComObject(d);
        }
    }

    static void Unwatch(object so)
    {
        try
        {
            ((IAudioSessionControl2)so).UnregisterAudioSessionNotification(SessionEvents);
            Marshal.FinalReleaseComObject(so);
        }
        catch (Exception) { }
    }

    /**
     * The endpoint's running streams go to `into`. Every session (running or not) gets SessionEvents once, so its
     * starting or stopping wakes the reader; `seen` collects them, to let go of the ones that are gone.
     */
    static void Collect(string id, Endpoint endpoint, List<Session> into, HashSet<object> seen)
    {
        IAudioSessionEnumerator list;
        if (endpoint.Manager.GetSessionEnumerator(out list) != 0 || list == null) return;
        try
        {
            int count;
            list.GetCount(out count);
            for (int j = 0; j < count; j++)
            {
                object so;
                if (list.GetSession(j, out so) != 0 || so == null) continue;
                // The same session comes back as the same object while we hold it (the runtime keeps one wrapper
                // per COM object); each time adds a reference, which the finally block takes back.
                bool keep = false;
                try
                {
                    IAudioSessionControl2 control = so as IAudioSessionControl2;
                    if (control == null) continue;
                    seen.Add(so);
                    if (!Watched.Contains(so) && control.RegisterAudioSessionNotification(SessionEvents) == 0)
                    {
                        Watched.Add(so);
                        keep = true;
                    }
                    int state;
                    if (control.GetState(out state) != 0 || state != AudioSessionStateActive) continue;
                    if (control.IsSystemSoundsSession() == 0) continue;
                    uint pid;
                    control.GetProcessId(out pid); // AUDCLNT_S_NO_SINGLE_PROCESS still gives the first one
                    if (pid == 0) continue;
                    Session s = new Session();
                    s.Flow = endpoint.Flow;
                    s.DeviceId = id;
                    s.DeviceJson = endpoint.Json;
                    s.Pid = (int)pid;
                    into.Add(s);
                }
                finally
                {
                    if (!keep) Marshal.ReleaseComObject(so);
                }
            }
        }
        finally
        {
            Marshal.ReleaseComObject(list);
        }
    }

    /** The endpoint as the report gives it: {"id", "name", "formFactor", "container"} (see the top). */
    static string DeviceOf(string id, IMMDevice d)
    {
        string json;
        if (Devices.TryGetValue(id, out json)) return json;
        StringBuilder b = new StringBuilder("{\"id\":").Append(Str(id));
        IPropertyStore store;
        if (d.OpenPropertyStore(0, out store) != 0) store = null;
        try
        {
            string name = store == null ? null : Read(store, FriendlyName) as string;
            object formFactor = store == null ? null : Read(store, FormFactor);
            object container = store == null ? null : Read(store, ContainerId);
            b.Append(",\"name\":").Append(Str(name ?? ""));
            if (formFactor is uint) b.Append(",\"formFactor\":").Append((uint)formFactor);
            if (container is Guid) b.Append(",\"container\":").Append(Str(((Guid)container).ToString("B")));
        }
        finally
        {
            if (store != null) Marshal.ReleaseComObject(store);
        }
        json = b.Append('}').ToString();
        Devices[id] = json;
        return json;
    }

    /** A property as a string, a number or a GUID; null if it's missing or of another type. */
    static object Read(IPropertyStore store, PropertyKey key)
    {
        PropVariant v;
        if (store.GetValue(ref key, out v) != 0) return null;
        try
        {
            if (v.vt == VT_LPWSTR && v.pointer != IntPtr.Zero) return Marshal.PtrToStringUni(v.pointer);
            if (v.vt == VT_UI4) return v.ui4;
            if (v.vt == VT_CLSID && v.pointer != IntPtr.Zero) return (Guid)Marshal.PtrToStructure(v.pointer, typeof(Guid));
            return null;
        }
        finally
        {
            PropVariantClear(ref v);
        }
    }

    // ---- processes ----

    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const uint TH32CS_SNAPPROCESS = 0x2;

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder name, ref uint size);

    [DllImport("kernel32.dll")]
    static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProcessEntry
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry entry);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry entry);

    /** The exe path and creation time of a running process; null if it can't be opened. */
    internal static string Exe(int pid, out long created)
    {
        created = 0;
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return null;
        try
        {
            long exit, kernel, user;
            GetProcessTimes(h, out created, out exit, out kernel, out user);
            StringBuilder name = new StringBuilder(1024);
            uint size = (uint)name.Capacity;
            return QueryFullProcessImageNameW(h, 0, name, ref size) ? name.ToString(0, (int)size) : null;
        }
        finally
        {
            CloseHandle(h);
        }
    }

    /** pid → parent pid, from one snapshot of the process list. */
    static Dictionary<int, int> Parents()
    {
        Dictionary<int, int> map = new Dictionary<int, int>();
        IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return map;
        try
        {
            ProcessEntry e = new ProcessEntry();
            e.dwSize = (uint)Marshal.SizeOf(typeof(ProcessEntry));
            for (bool ok = Process32FirstW(snap, ref e); ok; ok = Process32NextW(snap, ref e))
            {
                map[(int)e.th32ProcessID] = (int)e.th32ParentProcessID;
            }
        }
        finally
        {
            CloseHandle(snap);
        }
        return map;
    }

    /**
     * The process's exe path, then its parent's, and so on (up to ChainDepth). A parent that started after the child
     * is another process that got the dead parent's id: the chain stops there. Cached per pid and creation time.
     */
    static string[] Chain(int pid, ref Dictionary<int, int> parents)
    {
        long created;
        string exe = Exe(pid, out created);
        if (exe == null) return new string[0];
        KeyValuePair<long, string[]> cached;
        if (Chains.TryGetValue(pid, out cached) && cached.Key == created) return cached.Value;
        if (parents == null) parents = Parents();
        List<string> chain = new List<string>();
        chain.Add(exe);
        int at = pid;
        long atCreated = created;
        for (int i = 1; i < ChainDepth; i++)
        {
            int parent;
            if (!parents.TryGetValue(at, out parent) || parent <= 4 || parent == at) break;
            long parentCreated;
            string parentExe = Exe(parent, out parentCreated);
            if (parentExe == null || parentCreated > atCreated) break;
            chain.Add(parentExe);
            at = parent;
            atCreated = parentCreated;
        }
        string[] result = chain.ToArray();
        Chains[pid] = new KeyValuePair<long, string[]>(created, result);
        return result;
    }

    internal static string Str(string s)
    {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder(s.Length + 2);
        b.Append('"');
        foreach (char c in s)
        {
            switch (c)
            {
                case '"': b.Append("\\\""); break;
                case '\\': b.Append("\\\\"); break;
                case '\n': b.Append("\\n"); break;
                case '\r': b.Append("\\r"); break;
                case '\t': b.Append("\\t"); break;
                default:
                    if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
                    else b.Append(c);
                    break;
            }
        }
        b.Append('"');
        return b.ToString();
    }
}

/**
 * The titles of the meeting app's windows (from 1.0.3), read every second while Turnwise asks for some exes' windows,
 * and reported when they change. Nothing runs while none are asked for. A read lists the top-level windows (a few
 * hundred at most) and costs well under a millisecond.
 */
public static class MeetingWindows
{
    const int PollMs = 1000;
    /** Longer titles are cut here (GetWindowText's buffer). */
    const int MaxTitle = 512;
    /**
     * Each window's exe comes from its process id, cached: opening every process each second cost about 0.3 % of a
     * core. The cache is emptied this often, so a process id Windows gave to a new process is looked up again.
     */
    const int ForgetExesEvery = 60;

    static readonly AutoResetEvent Wake = new AutoResetEvent(false);
    static volatile string[] exes = new string[0];
    static readonly Dictionary<uint, string> ExeOf = new Dictionary<uint, string>();
    static int reads;

    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hwnd);

    /** For another process's window this reads the caption Windows keeps, without asking that process (no hang). */
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int max);

    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

    public static void Start()
    {
        Thread t = new Thread(Run);
        t.IsBackground = true;
        t.Start();
    }

    /** These exes' windows from now on (none: stop). */
    public static void Watch(string[] value)
    {
        string[] lower = new string[value.Length];
        for (int i = 0; i < value.Length; i++) lower[i] = value[i].ToLowerInvariant();
        exes = lower;
        Wake.Set();
    }

    static void Run()
    {
        string last = null;
        string[] lastAsked = null;
        while (true)
        {
            Wake.WaitOne(exes.Length > 0 ? PollMs : Timeout.Infinite);
            string[] asked = exes;
            // A new request is answered at once, even if the windows look the same.
            if (!ReferenceEquals(asked, lastAsked)) last = null;
            lastAsked = asked;
            if (asked.Length == 0)
            {
                ExeOf.Clear();
                continue;
            }
            if (++reads % ForgetExesEvery == 0) ExeOf.Clear();
            try
            {
                string now = Report(asked);
                if (now != last && ReferenceEquals(asked, exes))
                {
                    MicWatch.Emit("windows\t" + now);
                    last = now;
                }
            }
            catch (Exception)
            {
                last = null;
            }
        }
    }

    static string Report(string[] asked)
    {
        List<string> items = new List<string>();
        StringBuilder title = new StringBuilder(MaxTitle);
        EnumWindows(delegate (IntPtr h, IntPtr unused)
        {
            if (!IsWindowVisible(h)) return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            string exe;
            if (!ExeOf.TryGetValue(pid, out exe))
            {
                long created;
                string path = AudioSessions.Exe((int)pid, out created);
                exe = path == null ? "" : System.IO.Path.GetFileName(path).ToLowerInvariant();
                ExeOf[pid] = exe;
            }
            if (Array.IndexOf(asked, exe) < 0) return true;
            title.Length = 0;
            if (GetWindowTextW(h, title, MaxTitle) <= 0) return true;
            items.Add("{\"exe\":" + AudioSessions.Str(exe) + ",\"title\":" + AudioSessions.Str(title.ToString()) + "}");
            return true;
        }, IntPtr.Zero);
        items.Sort(StringComparer.Ordinal);
        return "[" + string.Join(",", items.ToArray()) + "]";
    }
}
