//go:build windows

package aicli

import (
	"context"
	"fmt"
	"os/exec"
	"syscall"
	"time"
	"unsafe"
)

const (
	createNoWindow                    = 0x08000000
	createSuspended                   = 0x00000004
	jobObjectExtendedLimitInformation = 9
	jobObjectLimitKillOnJobClose      = 0x00002000
	processSetQuota                   = 0x0100
	processTerminate                  = 0x0001
	th32csSnapThread                  = 0x00000004
	threadSuspendResume               = 0x0002
	invalidResumeCount                = ^uint32(0)
)

var (
	kernel32DLL                 = syscall.NewLazyDLL("kernel32.dll")
	procCreateJobObjectW        = kernel32DLL.NewProc("CreateJobObjectW")
	procSetInformationJobObject = kernel32DLL.NewProc("SetInformationJobObject")
	procAssignProcessToJob      = kernel32DLL.NewProc("AssignProcessToJobObject")
	procTerminateJobObject      = kernel32DLL.NewProc("TerminateJobObject")
	procOpenThread              = kernel32DLL.NewProc("OpenThread")
	procResumeThread            = kernel32DLL.NewProc("ResumeThread")
	procCreateToolhelp32Snap    = kernel32DLL.NewProc("CreateToolhelp32Snapshot")
	procThread32First           = kernel32DLL.NewProc("Thread32First")
	procThread32Next            = kernel32DLL.NewProc("Thread32Next")
)

type jobObjectBasicLimitInformation struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}

type ioCounters struct {
	ReadOperationCount  uint64
	WriteOperationCount uint64
	OtherOperationCount uint64
	ReadTransferCount   uint64
	WriteTransferCount  uint64
	OtherTransferCount  uint64
}

type jobObjectExtendedLimitInfo struct {
	BasicLimitInformation jobObjectBasicLimitInformation
	IoInfo                ioCounters
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

type threadEntry32 struct {
	Size           uint32
	Usage          uint32
	ThreadID       uint32
	OwnerProcessID uint32
	BasePri        int32
	DeltaPri       int32
	Flags          uint32
}

// prepareCommand configures child CLI processes so Windows GUI hosts (notespace-server
// built with -H=windowsgui) never allocate or flash console windows for the child or
// any grandchild spawned by .cmd/.bat shims.
func prepareCommand(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
	cmd.SysProcAttr.CreationFlags |= createNoWindow
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = 2 * time.Second
	}
}

// startCommand launches the CLI windowless and suspended, attaches it to a Windows Job
// Object configured with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, then resumes it so the
// entire process tree (e.g. cmd.exe -> node.exe) is cleanly reaped on exit or cancel.
// Callers using StdoutPipe must drain pipes before calling cmd.Wait(), then invoke cleanup().
func startCommand(ctx context.Context, cmd *exec.Cmd) (func(), error) {
	prepareCommand(cmd)
	cmd.SysProcAttr.CreationFlags |= createSuspended

	if err := cmd.Start(); err != nil {
		return nil, err
	}

	pid := uint32(cmd.Process.Pid)
	job, jobErr := attachProcessJob(pid)
	var stopCancel func() bool
	if jobErr == nil {
		stopCancel = context.AfterFunc(ctx, func() {
			terminateJob(job, 1)
		})
	}

	if err := resumeProcessThread(pid); err != nil {
		if stopCancel != nil {
			stopCancel()
		}
		if jobErr == nil {
			terminateJob(job, 1)
			_ = syscall.CloseHandle(job)
		}
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, fmt.Errorf("resume child process: %w", err)
	}

	cleanup := func() {
		if stopCancel != nil {
			stopCancel()
		}
		if jobErr == nil {
			terminateJob(job, 1)
			_ = syscall.CloseHandle(job)
		}
	}
	return cleanup, nil
}

func runCommand(ctx context.Context, cmd *exec.Cmd) error {
	cleanup, err := startCommand(ctx, cmd)
	if err != nil {
		return err
	}
	defer cleanup()
	return cmd.Wait()
}

func attachProcessJob(pid uint32) (syscall.Handle, error) {
	handle, _, err := procCreateJobObjectW.Call(0, 0)
	if handle == 0 {
		return 0, fmt.Errorf("CreateJobObjectW: %w", err)
	}
	job := syscall.Handle(handle)

	var info jobObjectExtendedLimitInfo
	info.BasicLimitInformation.LimitFlags = jobObjectLimitKillOnJobClose
	ok, _, err := procSetInformationJobObject.Call(
		uintptr(job),
		uintptr(jobObjectExtendedLimitInformation),
		uintptr(unsafe.Pointer(&info)),
		unsafe.Sizeof(info),
	)
	if ok == 0 {
		_ = syscall.CloseHandle(job)
		return 0, fmt.Errorf("SetInformationJobObject: %w", err)
	}

	proc, err := syscall.OpenProcess(processSetQuota|processTerminate, false, pid)
	if err != nil {
		_ = syscall.CloseHandle(job)
		return 0, fmt.Errorf("OpenProcess: %w", err)
	}
	defer func() { _ = syscall.CloseHandle(proc) }()

	ok, _, err = procAssignProcessToJob.Call(uintptr(job), uintptr(proc))
	if ok == 0 {
		_ = syscall.CloseHandle(job)
		return 0, fmt.Errorf("AssignProcessToJobObject: %w", err)
	}
	return job, nil
}

func resumeProcessThread(pid uint32) error {
	snap, _, err := procCreateToolhelp32Snap.Call(uintptr(th32csSnapThread), 0)
	if syscall.Handle(snap) == syscall.InvalidHandle {
		return fmt.Errorf("CreateToolhelp32Snapshot: %w", err)
	}
	defer func() { _ = syscall.CloseHandle(syscall.Handle(snap)) }()

	var entry threadEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	ok, _, err := procThread32First.Call(snap, uintptr(unsafe.Pointer(&entry)))
	if ok == 0 {
		return fmt.Errorf("Thread32First: %w", err)
	}
	for {
		if entry.OwnerProcessID == pid {
			thread, _, openErr := procOpenThread.Call(uintptr(threadSuspendResume), 0, uintptr(entry.ThreadID))
			if thread == 0 {
				return fmt.Errorf("OpenThread: %w", openErr)
			}
			prev, _, resumeErr := procResumeThread.Call(thread)
			_ = syscall.CloseHandle(syscall.Handle(thread))
			if uint32(prev) == invalidResumeCount {
				return fmt.Errorf("ResumeThread: %w", resumeErr)
			}
			return nil
		}
		ok, _, _ = procThread32Next.Call(snap, uintptr(unsafe.Pointer(&entry)))
		if ok == 0 {
			return fmt.Errorf("thread for pid %d not found", pid)
		}
	}
}

func terminateJob(job syscall.Handle, exitCode uint32) {
	if job == 0 {
		return
	}
	_, _, _ = procTerminateJobObject.Call(uintptr(job), uintptr(exitCode))
}
