//go:build windows

package aicli

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPrepareCommandSetsNoWindowFlags(t *testing.T) {
	cmd := exec.Command("cmd.exe", "/d", "/c", "echo ok")
	prepareCommand(cmd)
	if cmd.SysProcAttr == nil {
		t.Fatal("expected SysProcAttr to be initialized")
	}
	if !cmd.SysProcAttr.HideWindow {
		t.Fatal("expected HideWindow=true")
	}
	if cmd.SysProcAttr.CreationFlags&createNoWindow == 0 {
		t.Fatalf("expected CREATE_NO_WINDOW (0x%x) in CreationFlags, got 0x%x", createNoWindow, cmd.SysProcAttr.CreationFlags)
	}
}

func TestRunCommandExecutesCmdShimWithoutConsole(t *testing.T) {
	dir := t.TempDir()
	shim := filepath.Join(dir, "echo-shim.cmd")
	if err := os.WriteFile(shim, []byte("@echo off\r\necho SHIM_OK %1\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, shim, "hello")
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out

	if err := runCommand(ctx, cmd); err != nil {
		t.Fatalf("runCommand(.cmd) failed: %v (output=%q)", err, out.String())
	}
	if got := strings.TrimSpace(out.String()); got != "SHIM_OK hello" {
		t.Fatalf("unexpected shim output: %q", got)
	}
}

func TestRunCommandJobReapsDescendantOnTimeout(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()

	// Spawn a detached background child (ping.exe) that inherits stdout. Without a Windows
	// Job Object terminating the full process tree, cmd.Wait() would stall on the open pipe
	// or leave ping.exe orphaned after cmd.exe is killed.
	cmd := exec.CommandContext(ctx, "cmd.exe", "/d", "/c", "start /b ping.exe -n 30 127.0.0.1 >nul && ping.exe -n 30 127.0.0.1 >nul")
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out

	started := time.Now()
	err := runCommand(ctx, cmd)
	elapsed := time.Since(started)

	if err == nil {
		t.Fatal("expected timeout error")
	}
	if elapsed > 3*time.Second {
		t.Fatalf("expected prompt job-tree termination, took %s", elapsed)
	}
}
