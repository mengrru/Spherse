FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS builder
ARG TARGETOS=linux
ARG TARGETARCH=amd64
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w" -o /out/cloud ./cmd/cloud

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=builder /out/cloud /cloud
EXPOSE 8787
USER nonroot:nonroot
ENTRYPOINT ["/cloud"]
