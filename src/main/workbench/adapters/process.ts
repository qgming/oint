import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { executableCommand } from "../discovery";
import { windowsSystemExecutable } from "../windows-system";

export type JsonObject = Record<string, unknown>;
export const object = (value: unknown): JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
export const string = (value: unknown): string => (typeof value === "string" ? value : "");
export const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const messageOf = (value: unknown): string =>
  value instanceof Error ? value.message : String(value);
export const cancelled = (): Error =>
  Object.assign(new Error("任务已停止。"), { name: "AbortError" });

export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A process may fail before its caller reaches the corresponding await.
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

export async function timeout<T>(promise: Promise<T>, ms: number, description: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(description)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Only LF delimits RPC frames. U+2028/U+2029 are legitimate JSON string data. */
export class JsonLines {
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";
  constructor(
    private readonly receive: (value: JsonObject) => void,
    private readonly invalid: (line: string) => void,
  ) {}
  push(chunk: Buffer): void {
    this.buffer += this.decoder.write(chunk);
    if (this.buffer.length > 64 * 1024 * 1024) throw new Error("CLI 协议消息超过 64 MiB。");
    while (this.buffer.includes("\n")) {
      const end = this.buffer.indexOf("\n");
      const line = this.buffer.slice(0, end).replace(/\r$/, "");
      this.buffer = this.buffer.slice(end + 1);
      if (!line.trim()) continue;
      try {
        this.receive(object(JSON.parse(line)));
      } catch (error) {
        if (error instanceof SyntaxError) this.invalid(line);
        else throw error;
      }
    }
  }
}

/** Windows quoting for CreateProcess, never cmd.exe or PowerShell evaluation. */
export function windowsArgument(value: string): string {
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

const jobNames = new WeakMap<ChildProcessWithoutNullStreams, string>();
const sessionChildren = new WeakSet<ChildProcessWithoutNullStreams>();

function jobScript(
  executable: string,
  args: string[],
  cwd: string,
  jobName: string,
  ownerPid: number,
  session = false,
): string {
  const encode = (value: string) =>
    `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(value).toString("base64")}'))`;
  return `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class OintJob {
 [StructLayout(LayoutKind.Sequential)] struct Basic { public long processTime,jobTime; public uint flags; public UIntPtr min,max; public uint processes; public UIntPtr affinity; public uint priority,scheduling; }
 [StructLayout(LayoutKind.Sequential)] struct Counters { public ulong a,b,c,d,e,f; }
 [StructLayout(LayoutKind.Sequential)] struct Extended { public Basic basic; public Counters counters; public UIntPtr processMemory,jobMemory,peakProcess,peakJob; }
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup { public int size; public string reserved,desktop,title; public uint x,y,xsize,ysize,xchars,ychars,fill,flags; public short show,reserved2; public IntPtr reservedPointer,input,output,error; }
 [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process,thread; public uint processId,threadId; }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref Extended info,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessW(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr environment,string cwd,ref Startup startup,out ProcessInfo info);
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
 [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
 [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
 [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);
 [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job,int kind,IntPtr data,uint size,IntPtr returned);
 [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint rights,bool inherit,uint pid);
 [DllImport("kernel32.dll")] static extern uint WaitForMultipleObjects(uint count,IntPtr[] handles,bool all,uint timeout);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 static void StopJob(IntPtr job) {
  TerminateJobObject(job,1); IntPtr data=Marshal.AllocHGlobal(48);
  try { for(int i=0;i<1500;i++) { if(!QueryInformationJobObject(job,1,data,48,IntPtr.Zero)) throw new Exception("Cannot confirm CLI job exit"); if(Marshal.ReadInt32(data,40)==0) return; System.Threading.Thread.Sleep(10); } throw new Exception("CLI descendants did not stop"); }
  finally { Marshal.FreeHGlobal(data); }
 }
 public static int Run(string executable,string command,string cwd) {
  IntPtr owner=OpenProcess(0x00100000,false,${ownerPid});
  if(owner==IntPtr.Zero) throw new Exception("Oint owner is no longer running");
  IntPtr job=CreateJobObject(IntPtr.Zero,"${jobName}");
  if(job==IntPtr.Zero) { CloseHandle(owner); throw new Exception("Cannot create CLI job: "+Marshal.GetLastWin32Error()); }
  ProcessInfo info=new ProcessInfo();
  try {
   Extended limits=new Extended(); limits.basic.flags=0x2000;
   if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Extended)))) throw new Exception("Cannot configure CLI job: "+Marshal.GetLastWin32Error());
   Startup startup=new Startup();startup.size=Marshal.SizeOf(typeof(Startup));startup.flags=0x100;
   startup.input=GetStdHandle(-10);startup.output=GetStdHandle(-11);startup.error=GetStdHandle(-12);
   SetHandleInformation(startup.input,1,1);SetHandleInformation(startup.output,1,1);SetHandleInformation(startup.error,1,1);
   if(!CreateProcessW(executable,new StringBuilder(command),IntPtr.Zero,IntPtr.Zero,true,0x08000004,IntPtr.Zero,cwd,ref startup,out info)) throw new Exception("Cannot launch CLI: "+Marshal.GetLastWin32Error());
   if(!AssignProcessToJobObject(job,info.process)) { TerminateProcess(info.process,1); throw new Exception("Cannot contain CLI process: "+Marshal.GetLastWin32Error()); }
   if(ResumeThread(info.thread)==0xffffffff) { TerminateProcess(info.process,1); throw new Exception("Cannot resume CLI startup"); }
   ${session ? 'Console.Error.WriteLine("\\nOINT_NATIVE_PID:"+info.processId);' : ""}
   uint ended=WaitForMultipleObjects(2,new IntPtr[]{owner,info.process},false,0xffffffff);
   if(ended==0) return 1;
   if(ended!=1) throw new Exception("Cannot observe CLI owner lifetime");
   uint code; GetExitCodeProcess(info.process,out code);
   ${
     session
       ? `Console.Error.WriteLine("\\nOINT_NATIVE_EXIT:"+code);
   IntPtr remaining=Marshal.AllocHGlobal(48);
   try { while(WaitForSingleObject(owner,250)==258) {
    if(!QueryInformationJobObject(job,1,remaining,48,IntPtr.Zero)) throw new Exception("Cannot observe session descendants");
    if(Marshal.ReadInt32(remaining,40)==0) break;
   } } finally { Marshal.FreeHGlobal(remaining); }`
       : ""
}
   return unchecked((int)code);
  } finally { try { StopJob(job); } finally { if(info.thread!=IntPtr.Zero) CloseHandle(info.thread); if(info.process!=IntPtr.Zero) CloseHandle(info.process); CloseHandle(job); CloseHandle(owner); } }
 }
}
'@
try { $result = [OintJob]::Run(${encode(executable)},${encode([executable, ...args].map(windowsArgument).join(" "))},${encode(cwd)}); exit $result }
catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
`;
}

/** A kill-on-close Windows job contains even double-forked/background children. */
export function ownedWindowsCommand(
  executable: string,
  args: string[],
  cwd: string,
  ownerPid: number,
  session = false,
): { executable: string; args: string[]; jobName: string } {
  const jobName = `Local\\Oint-${randomUUID()}`;
  return {
    executable: windowsSystemExecutable("powershell"),
    jobName,
    args: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(
        jobScript(executable, args, cwd, jobName.replace(/\\/g, "\\\\"), ownerPid, session),
        "utf16le",
      ).toString("base64"),
    ],
  };
}

export function spawnOwned(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  session = false,
): ChildProcessWithoutNullStreams {
  if (process.platform !== "win32")
    return spawn(executable, args, { cwd, env, detached: true, stdio: "pipe" });
  const command = ownedWindowsCommand(executable, args, cwd, process.pid, session);
  const child = spawn(command.executable, command.args, {
    cwd,
    env,
    windowsHide: true,
    stdio: "pipe",
  });
  jobNames.set(child, command.jobName);
  if (session) sessionChildren.add(child);
  return child;
}

// This helper holds native process handles throughout the pause. That prevents a
// recycled PID from being resumed. It can touch only the tree rooted at our own
// newly spawned CLI. The root is frozen before descendants are enumerated, and
// enumeration repeats until all descendants are frozen. No model instruction is
// relied upon for the parent/child filesystem exclusion.
function freezeScript(pid: number, jobName?: string): string {
  return `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class OintPause {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Entry { public uint size,usage,pid; public IntPtr heap; public uint module,threads,parent; public int priority; public uint flags; [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string exe; }
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags,uint pid);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap,ref Entry entry);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap,ref Entry entry);
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint rights,bool inherit,uint pid);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr OpenJobObject(uint access,bool inherit,string name);
 [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job,int kind,IntPtr data,uint size,IntPtr returned);
 [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr handle);
 [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr handle);
 static readonly Dictionary<uint,IntPtr> paused = new Dictionary<uint,IntPtr>();
 static IntPtr ownedJob=IntPtr.Zero;
 static bool PauseOne(uint pid,bool required) {
  if(paused.ContainsKey(pid)) return false;
  IntPtr h=OpenProcess(0x00100800,false,pid);
  if(h==IntPtr.Zero) { if(required) throw new Exception("Cannot open CLI process for suspension: "+pid); return false; }
  if(WaitForSingleObject(h,0)==0) { CloseHandle(h); return false; }
  int result=NtSuspendProcess(h);
  if(result!=0) { CloseHandle(h); throw new Exception("Cannot suspend CLI process: "+pid+" ("+result+")"); }
  paused.Add(pid,h); return true;
 }
 public static void Pause(uint root,string jobName) {
  if(jobName.Length>0) {
   IntPtr job=OpenJobObject(12,false,jobName); ownedJob=job;
   if(job==IntPtr.Zero) throw new Exception("Cannot open owned CLI job");
   IntPtr data=Marshal.AllocHGlobal(1024*1024);
   try {
    for(int pass=0;pass<128;pass++) {
     if(!QueryInformationJobObject(job,3,data,1024*1024,IntPtr.Zero)) throw new Exception("Cannot enumerate owned CLI job");
     int count=Marshal.ReadInt32(data,4); bool added=false;
     if(count<0 || count>65536) throw new Exception("Invalid CLI job membership");
     for(int i=0;i<count;i++) { uint pid=(uint)Marshal.ReadIntPtr(data,8+i*IntPtr.Size).ToInt64(); added=PauseOne(pid,true)||added; }
     if(!added) return;
    }
    throw new Exception("CLI job did not quiesce");
   } finally { Marshal.FreeHGlobal(data); }
  }
  PauseOne(root,true);
  for(int pass=0;pass<128;pass++) {
   bool added=false;
   IntPtr snap=CreateToolhelp32Snapshot(2,0);
   if(snap==new IntPtr(-1)) throw new Exception("Cannot enumerate CLI descendants");
   try { Entry entry=new Entry();entry.size=(uint)Marshal.SizeOf(typeof(Entry));
    if(Process32FirstW(snap,ref entry)) do { if(paused.ContainsKey(entry.parent)) added=PauseOne(entry.pid,true)||added; } while(Process32NextW(snap,ref entry));
   } finally { CloseHandle(snap); }
   if(!added) return;
  }
  throw new Exception("CLI process tree did not quiesce");
 }
 public static void Release(bool resume) {
  // Unexpected host EOF or helper exception must never unfreeze a parent while
  // its child is working. Kill the owned native job before releasing handles.
  if(!resume && ownedJob!=IntPtr.Zero) TerminateJobObject(ownedJob,1);
  var handles=new List<IntPtr>(paused.Values); handles.Reverse();
  foreach(IntPtr h in handles) { if(WaitForSingleObject(h,0)!=0 && (resume || ownedJob!=IntPtr.Zero)) NtResumeProcess(h); CloseHandle(h); }
  paused.Clear(); if(ownedJob!=IntPtr.Zero) { CloseHandle(ownedJob); ownedJob=IntPtr.Zero; }
 }
}
'@
$resume = $false
try { [OintPause]::Pause(${pid},'${jobName ?? ""}'); [Console]::Out.WriteLine('OINT_PAUSED'); [Console]::Out.Flush(); $resume = [Console]::In.ReadLine() -eq 'resume' }
finally { [OintPause]::Release($resume) }
`;
}

function terminateJobScript(jobName: string): string {
  return `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Threading;
using System.Runtime.InteropServices;
public static class OintStopJob {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr OpenJobObject(uint access,bool inherit,string name);
 [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job,int kind,IntPtr data,uint size,IntPtr returned);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 public static void Stop(string name) {
  IntPtr job=OpenJobObject(12,false,name);
  if(job==IntPtr.Zero) { if(Marshal.GetLastWin32Error()==2) return; throw new Exception("Cannot open CLI job to stop: "+Marshal.GetLastWin32Error()); }
  IntPtr data=Marshal.AllocHGlobal(48);
  try {
   if(!TerminateJobObject(job,1)) throw new Exception("Cannot terminate CLI job");
   for(int i=0;i<1500;i++) {
    if(!QueryInformationJobObject(job,1,data,48,IntPtr.Zero)) throw new Exception("Cannot confirm CLI job exit");
    if(Marshal.ReadInt32(data,40)==0) return;
    Thread.Sleep(10);
   }
   throw new Exception("CLI descendants did not stop");
  } finally { Marshal.FreeHGlobal(data);CloseHandle(job); }
 }
}
'@
try { [OintStopJob]::Stop('${jobName}') } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
`;
}

export class OwnedProcess {
  readonly exited = deferred<void>();
  readonly nativeExited = deferred<void>();
  readonly pauseLost = deferred<never>();
  private stopPromise?: Promise<void>;
  private pauseRelease?: () => Promise<void>;
  private pauseHelper?: ChildProcessWithoutNullStreams;
  private didExit = false;
  private nativeDidExit = false;
  private nativePid?: number;
  stderr = "";

  get paused(): boolean {
    return this.pauseRelease !== undefined;
  }

  get alive(): boolean {
    return !this.didExit;
  }

  get running(): boolean {
    return !this.didExit && !this.nativeDidExit;
  }

  get job(): { name: string; rootPid?: number } | undefined {
    const name = jobNames.get(this.child);
    return name ? { name, rootPid: this.nativePid } : undefined;
  }

  constructor(readonly child: ChildProcessWithoutNullStreams) {
    let diagnostic = "";
    child.stderr.on("data", (data: Buffer) => {
      const text = data.toString("utf8");
      this.stderr = (this.stderr + text).slice(-12_000);
      if (sessionChildren.has(child)) {
        diagnostic = (diagnostic + text).slice(-12_000);
        const pid = /(?:^|\n)OINT_NATIVE_PID:(\d+)\r?\n/.exec(diagnostic);
        if (pid) this.nativePid = Number(pid[1]);
        if (/(?:^|\n)OINT_NATIVE_EXIT:\d+\r?\n/.test(diagnostic)) {
          this.nativeDidExit = true;
          this.nativeExited.resolve();
        }
        this.stderr = this.stderr.replace(/^OINT_NATIVE_(?:PID|EXIT):\d+\r?\n/gm, "");
      }
    });
    child.stdin.on("error", () => undefined);
    child.on("error", (error) => {
      this.didExit = true;
      this.nativeExited.resolve();
      this.exited.reject(error);
    });
    // PID-based fallback must stop as soon as the root exits; stream close can
    // occur later and its numeric PID could already have been recycled.
    child.on("exit", () => {
      this.didExit = true;
      this.nativeExited.resolve();
    });
    child.on("close", () => {
      this.didExit = true;
      this.nativeExited.resolve();
      this.exited.resolve();
    });
  }

  static async start(
    target: string,
    args: string[],
    cwd: string,
    env?: NodeJS.ProcessEnv,
    session = false,
  ): Promise<OwnedProcess> {
    const command = await executableCommand(target, args);
    return new OwnedProcess(
      spawnOwned(command.executable, command.args, cwd, { ...command.env, ...env }, session),
    );
  }

  async pause(): Promise<() => Promise<void>> {
    if (this.didExit || !this.child.pid) throw new Error("CLI 已退出，无法派遣子代理。");
    if (this.pauseRelease) throw new Error("已有子代理正在执行。");
    if (process.platform !== "win32") {
      process.kill(-this.child.pid, "SIGSTOP");
      const release = async () => {
        if (!this.didExit && this.child.pid) process.kill(-this.child.pid, "SIGCONT");
        this.pauseRelease = undefined;
      };
      this.pauseRelease = release;
      return release;
    }
    const helper = spawn(
      windowsSystemExecutable("powershell"),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(freezeScript(this.child.pid, jobNames.get(this.child)), "utf16le").toString(
          "base64",
        ),
      ],
      { windowsHide: true, stdio: "pipe" },
    );
    this.pauseHelper = helper;
    const ready = deferred<void>();
    const ended = deferred<void>();
    let errors = "";
    let output = "";
    helper.stdin.on("error", () => undefined);
    helper.stderr.on("data", (data: Buffer) => {
      errors += data.toString();
    });
    helper.stdout.on("data", (data: Buffer) => {
      output += data.toString();
      if (output.includes("OINT_PAUSED")) ready.resolve();
    });
    helper.on("error", (error) => {
      ready.reject(error);
      ended.reject(error);
    });
    let released = false;
    helper.on("close", (code) => {
      const error = new Error(`暂停 CLI 失败：${errors || `helper exit ${code}`}`);
      this.pauseHelper = undefined;
      ready.reject(error);
      ended.resolve();
      if (!released) {
        this.pauseLost.reject(error);
        void this.stop().catch(() => undefined);
      }
    });
    const release = async () => {
      if (released) return;
      released = true;
      this.pauseHelper?.stdin.end("resume\n");
      await timeout(ended.promise, 20_000, "恢复 CLI 进程超时。");
      this.pauseRelease = undefined;
    };
    this.pauseRelease = release;
    try {
      await timeout(ready.promise, 20_000, "暂停 CLI 进程超时，未派遣子代理。");
    } catch (error) {
      await release();
      throw error;
    }
    return release;
  }

  /** Idempotent, and waits for the owned tree kill, not merely child.kill(). */
  stop(): Promise<void> {
    this.stopPromise ??= this.stopTree().catch((error: unknown) => {
      // Keep one in-flight stop, but a later host/dispose retry must really
      // retry cleanup after a transient OS/helper failure.
      this.stopPromise = undefined;
      throw error;
    });
    return this.stopPromise;
  }

  /** Let completed turns flush their native transcript before enforcing exit. */
  async finish(): Promise<void> {
    if (!this.didExit && !this.paused) {
      this.child.stdin.end();
      await timeout(this.exited.promise, 2500, "CLI 正常退出等待超时。").catch(() => undefined);
    }
    await this.stop();
  }

  private async stopTree(): Promise<void> {
    const pid = this.child.pid;
    const jobName = jobNames.get(this.child);
    if (jobName) {
      // Explicitly terminate the job and verify ActiveProcesses==0. Waiting for
      // only the launcher exit would miss descendants with detached stdio.
      await timeout(
        new Promise<void>((resolve, reject) => {
          const helper = spawn(
            windowsSystemExecutable("powershell"),
            [
              "-NoLogo",
              "-NoProfile",
              "-NonInteractive",
              "-EncodedCommand",
              Buffer.from(terminateJobScript(jobName), "utf16le").toString("base64"),
            ],
            { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
          );
          let errors = "";
          helper.stderr.on("data", (data: Buffer) => {
            errors += data.toString();
          });
          helper.once("error", reject);
          helper.once("close", (code) => {
            if (code === 0) resolve();
            else reject(new Error(`无法确认 CLI 子进程停止：${errors}`));
          });
        }),
        20_000,
        "停止 CLI 子进程超时。",
      );
    }
    if (pid && !this.didExit) {
      if (process.platform === "win32") {
        const code = await new Promise<number | null>((resolve, reject) => {
          const killer = spawn(
            windowsSystemExecutable("taskkill"),
            ["/PID", String(pid), "/T", "/F"],
            { windowsHide: true, stdio: "ignore" },
          );
          killer.once("error", reject);
          killer.once("close", resolve);
        });
        if (code !== 0 && !this.didExit) {
          // Terminating the job can end the launcher before taskkill opens its
          // PID, so a transient "not found" must not be reported as a failed
          // stop. The final exit wait below still verifies the real outcome.
          await Promise.race([
            this.exited.promise,
            new Promise<void>((resolve) => setTimeout(resolve, 1_000)),
          ]);
          if (!this.didExit) throw new Error(`无法停止 CLI 进程树 (${pid}, ${code})。`);
        }
      } else {
        try {
          process.kill(-pid, "SIGKILL");
          // SIGKILL also terminates suspended processes. Do not send SIGCONT
          // afterward: macOS can reject signals to the already dying group.
          this.pauseRelease = undefined;
        } catch (error) {
          if (!this.didExit) throw error;
        }
      }
    }
    await this.pauseRelease?.();
    await timeout(this.exited.promise, 20_000, "CLI 进程未确认退出，项目仍被锁定。");
  }
}

export class JsonTransport {
  private nextId = 0;
  private readonly pending = new Map<string, ReturnType<typeof deferred<JsonObject>>>();
  onMessage: (message: JsonObject) => void = () => undefined;
  readonly failed = deferred<never>();

  constructor(
    readonly process: OwnedProcess,
    private readonly mode: "jsonrpc" | "pi" | "acp",
  ) {
    const lines = new JsonLines(
      (message) => this.receive(message),
      (line) => {
        // Some installed extensions print diagnostics to stdout; do not interpret
        // them as protocol messages or expose possibly credential-bearing stderr.
        if (line.length > 1024 * 1024) this.fail(new Error("CLI 返回了无效协议消息。"));
      },
    );
    process.child.stdout.on("data", (data: Buffer) => {
      try {
        lines.push(data);
      } catch (error) {
        this.fail(error);
      }
    });
    void process.nativeExited.promise.then(
      () =>
        this.fail(
          new Error(
            `CLI 已退出。${process.stderr.trim() ? `\n${process.stderr.trim().slice(-2000)}` : ""}`,
          ),
        ),
      (error: unknown) => this.fail(error),
    );
    void process.exited.promise.catch((error: unknown) => this.fail(error));
    void process.pauseLost.promise.catch((error: unknown) => this.fail(error));
  }

  send(message: JsonObject): void {
    if (this.process.child.stdin.destroyed) throw new Error("CLI 输入通道已关闭。");
    this.process.child.stdin.write(
      `${JSON.stringify(this.mode === "acp" ? { ...message, jsonrpc: "2.0" } : message)}\n`,
    );
  }

  async request(method: string, params: JsonObject = {}, waitMs = 30_000): Promise<JsonObject> {
    const id = `oint-${++this.nextId}`;
    const pending = deferred<JsonObject>();
    this.pending.set(id, pending);
    this.send(this.mode === "pi" ? { id, type: method, ...params } : { id, method, params });
    try {
      return await timeout(pending.promise, waitMs, `CLI 请求超时：${method}`);
    } finally {
      this.pending.delete(id);
    }
  }

  reply(id: unknown, result: JsonObject): void {
    this.send({ id, result });
  }
  reject(id: unknown, message: string): void {
    this.send({ id, error: { code: -32603, message } });
  }

  private receive(message: JsonObject): void {
    const pending = this.pending.get(String(message.id));
    const response = this.mode === "pi" ? message.type === "response" : !message.method;
    if (pending && response) {
      if (message.error || message.success === false)
        pending.reject(
          Object.assign(
            new Error(
              string(object(message.error).message) || string(message.error) || "CLI 请求失败。",
            ),
            { code: object(message.error).code },
          ),
        );
      else pending.resolve(this.mode === "pi" ? object(message.data) : object(message.result));
      return;
    }
    this.onMessage(message);
  }

  private fail(error: unknown): void {
    this.failed.reject(error);
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}
