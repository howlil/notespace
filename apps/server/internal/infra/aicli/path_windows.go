//go:build windows

package aicli

import (
	"os"
	"syscall"
	"unsafe"
)

const (
	hkeyCurrentUser  = uintptr(0x80000001)
	hkeyLocalMachine = uintptr(0x80000002)
	rrfRtRegSz       = 0x00000002
	rrfRtRegExpandSz = 0x00000004
	maxRegPathBytes  = 1024 * 1024
)

var (
	advapi32DLL      = syscall.NewLazyDLL("advapi32.dll")
	procRegGetValueW = advapi32DLL.NewProc("RegGetValueW")
)

// readLivePathEntries merges Windows HKLM + HKCU Registry PATH with the current
// process PATH so CLIs installed after Notespace Desktop launched are discovered
// immediately upon refresh without restarting the app.
func readLivePathEntries() []string {
	var sources []string
	if sysPath := readWindowsRegistryPath(true); sysPath != "" {
		sources = append(sources, sysPath)
	}
	if userPath := readWindowsRegistryPath(false); userPath != "" {
		sources = append(sources, userPath)
	}
	if procPath := os.Getenv("PATH"); procPath != "" {
		sources = append(sources, procPath)
	}
	return mergePathEntries(sources...)
}

func readWindowsRegistryPath(machine bool) string {
	root := hkeyCurrentUser
	subkey := "Environment"
	if machine {
		root = hkeyLocalMachine
		subkey = `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`
	}
	subkeyPtr, err := syscall.UTF16PtrFromString(subkey)
	if err != nil {
		return ""
	}
	valuePtr, err := syscall.UTF16PtrFromString("Path")
	if err != nil {
		return ""
	}
	flags := uint32(rrfRtRegSz | rrfRtRegExpandSz)
	var byteLen uint32
	ret, _, _ := procRegGetValueW.Call(
		root,
		uintptr(unsafe.Pointer(subkeyPtr)),
		uintptr(unsafe.Pointer(valuePtr)),
		uintptr(flags),
		0,
		0,
		uintptr(unsafe.Pointer(&byteLen)),
	)
	if ret != 0 || byteLen < 2 || byteLen > maxRegPathBytes {
		return ""
	}
	buf := make([]uint16, (byteLen+1)/2)
	actualBytes := uint32(len(buf) * 2)
	ret, _, _ = procRegGetValueW.Call(
		root,
		uintptr(unsafe.Pointer(subkeyPtr)),
		uintptr(unsafe.Pointer(valuePtr)),
		uintptr(flags),
		0,
		uintptr(unsafe.Pointer(&buf[0])),
		uintptr(unsafe.Pointer(&actualBytes)),
	)
	if ret != 0 {
		return ""
	}
	return syscall.UTF16ToString(buf)
}
