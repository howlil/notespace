//go:build !windows

package aicli

import "os"

func readLivePathEntries() []string {
	return mergePathEntries(os.Getenv("PATH"))
}
