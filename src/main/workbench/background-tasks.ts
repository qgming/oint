import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BackendId, BackgroundTask } from "@/shared/workbench";
import { windowsSystemExecutable } from "./windows-system";

const execute = promisify(execFile);
export interface BackgroundJob {
  name: string;
  rootPid?: number;
  backend: BackendId;
}

/** Read only the jobs created by this host. Never infer ownership from reused PIDs. */
export async function readBackgroundTasks(jobs: BackgroundJob[]): Promise<BackgroundTask[]> {
  if (process.platform !== "win32" || !jobs.length) return [];
  const script = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class OintJobStatus {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr OpenJobObject(uint access,bool inherit,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,IntPtr data,uint size,IntPtr returned);
 [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr process,IntPtr job,out bool belongs);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 public static string[] Read(string name,int root) {
  IntPtr job=OpenJobObject(4,false,name);
  if(job==IntPtr.Zero) { if(Marshal.GetLastWin32Error()==2) return new string[0]; throw new Exception("Cannot inspect CLI job"); }
  IntPtr data=Marshal.AllocHGlobal(1024*1024);
  var result=new List<string>();
  try {
   if(!QueryInformationJobObject(job,3,data,1024*1024,IntPtr.Zero)) throw new Exception("Cannot read CLI job membership");
   int count=Marshal.ReadInt32(data,4);
   if(count<0 || count>65536) throw new Exception("Invalid CLI job membership");
   for(int i=0;i<count;i++) {
    int pid=(int)Marshal.ReadIntPtr(data,8+i*IntPtr.Size).ToInt64(); if(pid==root) continue;
    try { using(var p=Process.GetProcessById(pid)) {
     bool belongs; if(!IsProcessInJob(p.Handle,job,out belongs) || !belongs || p.HasExited) continue;
     string processName=p.ProcessName;
     if(String.Equals(processName,"conhost",StringComparison.OrdinalIgnoreCase) || String.Equals(processName,"OpenConsole",StringComparison.OrdinalIgnoreCase)) continue;
     result.Add(pid+"\\t"+p.StartTime.ToUniversalTime().Ticks+"\\t"+processName);
    } } catch(ArgumentException) {} catch(InvalidOperationException) {}
   }
   return result.ToArray();
  } finally { Marshal.FreeHGlobal(data);CloseHandle(job); }
 }
}
'@
$jobs = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(JSON.stringify(jobs)).toString("base64")}')) | ConvertFrom-Json
$items = @()
foreach ($job in $jobs) {
 foreach ($line in [OintJobStatus]::Read($job.name,[int]$job.rootPid)) {
  $fields = $line.Split([char]9)
  $items += @{ id = $job.name + ':' + $fields[0] + ':' + $fields[1]; pid = [int]$fields[0]; name = $fields[2]; backend = $job.backend; status = 'running' }
 }
}
ConvertTo-Json -InputObject @($items) -Compress
`;
  const { stdout } = await execute(
    windowsSystemExecutable("powershell"),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    { windowsHide: true, timeout: 10_000, maxBuffer: 1024 * 1024 },
  );
  return JSON.parse(stdout.replace(/^\uFEFF/, "").trim()) as BackgroundTask[];
}
