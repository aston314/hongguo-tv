module github.com/aston314/hongguo-tv

go 1.25

require github.com/skip2/go-qrcode v0.0.0-20200617195104-da1b6568686e

require (
	github.com/beilunyang/openhongguo v0.0.0-00010101000000-000000000000
	github.com/dop251/goja v0.0.0-20250531102226-cb187b08699c
	github.com/dop251/goja_nodejs v0.0.0-20260918173711-b481721df8a2
)

require (
	github.com/dlclark/regexp2 v1.11.4 // indirect
	github.com/dop251/base64dec v0.0.0-20231022112746-c6c9f9a96217 // indirect
	github.com/go-sourcemap/sourcemap v2.1.4+incompatible // indirect
	github.com/google/pprof v0.0.0-20240727154555-813a5fbdbec8 // indirect
	golang.org/x/text v0.16.0 // indirect
)

replace github.com/beilunyang/openhongguo => github.com/margbug01/openhongguo v0.4.2-0.20261203031615-37a904767800
