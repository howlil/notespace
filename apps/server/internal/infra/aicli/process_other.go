//go:build !windows

package aicli

import (
	"context"
	"os/exec"
	"time"
)

func prepareCommand(cmd *exec.Cmd) {
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = 2 * time.Second
	}
}

func startCommand(_ context.Context, cmd *exec.Cmd) (func(), error) {
	prepareCommand(cmd)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return func() {}, nil
}

func runCommand(ctx context.Context, cmd *exec.Cmd) error {
	cleanup, err := startCommand(ctx, cmd)
	if err != nil {
		return err
	}
	defer cleanup()
	return cmd.Wait()
}
