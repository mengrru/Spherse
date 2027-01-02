package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/blobstore"
	"github.com/mengrru/Spherse/services/cloud/internal/config"
	"github.com/mengrru/Spherse/services/cloud/internal/credits"
	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/db"
	"github.com/mengrru/Spherse/services/cloud/internal/httpapi"
	"github.com/mengrru/Spherse/services/cloud/internal/llm"
	"github.com/mengrru/Spherse/services/cloud/internal/session"
	"github.com/mengrru/Spherse/services/cloud/internal/supabase"
	cloudsync "github.com/mengrru/Spherse/services/cloud/internal/sync"
)

func main() {
	levelVar := new(slog.LevelVar)
	levelVar.Set(slog.LevelInfo)
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: levelVar}))
	if err := run(logger, levelVar); err != nil {
		logger.Error("cloud service exited with error", "err", err)
		os.Exit(1)
	}
}

func run(logger *slog.Logger, levelVar *slog.LevelVar) error {
	cfg, err := config.LoadFromEnv()
	if err != nil {
		return fmt.Errorf("load config: %w", err)
	}
	levelVar.Set(cfg.LogLevel)

	rootCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	pool, err := db.NewPoolWithMaxConns(rootCtx, cfg.DatabaseURL, cfg.DBMaxConns)
	if err != nil {
		return err
	}
	defer pool.Close()

	if cfg.AutoMigrate {
		migPool := pool
		if cfg.MigrationDatabaseURL != cfg.DatabaseURL {
			migPool, err = db.NewPoolWithMaxConns(rootCtx, cfg.MigrationDatabaseURL, 2)
			if err != nil {
				return fmt.Errorf("create migration pool: %w", err)
			}
		}
		migCtx, cancel := context.WithTimeout(rootCtx, 30*time.Second)
		err = db.Migrate(migCtx, migPool)
		cancel()
		if migPool != pool {
			migPool.Close()
		}
		if err != nil {
			return fmt.Errorf("run migrations: %w", err)
		}
	}

	httpClient := supabase.NewPooledHTTPClient(10 * time.Second)
	supaClient := supabase.NewClient(cfg.SupabaseURL, cfg.SupabasePublishableKey, httpClient)
	verifier, err := supabase.NewJWKSVerifier(rootCtx, cfg.SupabaseURL, httpClient)
	if err != nil {
		return err
	}

	store := session.NewPostgresStore(pool)
	sessMgr := session.NewManager(session.ManagerOptions{
		Store:           store,
		KeyRing:         cfg.KeyRing,
		AuthClient:      supaClient,
		Verifier:        verifier,
		Logger:          logger,
		AllowHTTPAvatar: cfg.CloudEnv == "dev",
	})

	creditsStore := credits.NewPostgresStore(pool)
	creditsSvc := credits.NewService(credits.ServiceOptions{
		Store:                creditsStore,
		InitialGrantMicro:    cfg.InitialCreditsMicro,
		MaxConcurrentStreams: cfg.MaxConcurrentLLMStreams,
		Logger:               logger,
	})

	var syncSvc *cloudsync.Service
	if cfg.BlobStoreConfigured() {
		blobs, err := blobstore.NewS3Store(blobstore.S3Config{
			Endpoint:        cfg.BlobS3Endpoint,
			Region:          cfg.BlobS3Region,
			Bucket:          cfg.BlobS3Bucket,
			AccessKeyID:     cfg.BlobS3AccessKeyID,
			SecretAccessKey: cfg.BlobS3SecretAccessKey,
			ForcePathStyle:  cfg.BlobS3ForcePathStyle,
			HTTPClient:      httpClient,
		})
		if err != nil {
			return fmt.Errorf("init blob store: %w", err)
		}
		syncSvc = cloudsync.NewService(cloudsync.ServiceOptions{
			Store: cloudsync.NewPostgresStore(pool),
			Blobs: blobs,
			Quota: cloudsync.QuotaConfig{
				MaxFileBytes:     cfg.SyncMaxFileBytes,
				MaxSpaceBytes:    cfg.SyncMaxSpaceBytes,
				MaxUserBytes:     cfg.SyncMaxUserBytes,
				MaxSpacesPerUser: cfg.SyncMaxSpacesPerUser,
			},
			Logger: logger,
		})
	} else {
		logger.Warn("BLOB_S3_* is not configured; /v1/spaces/* will return 503")
	}

	gcCtx, cancelGC := context.WithCancel(rootCtx)
	sessMgr.StartGC(gcCtx)
	creditsSvc.StartGC(gcCtx)
	if syncSvc != nil {
		syncSvc.StartGC(gcCtx)
	}

	drainCtx, cancelDrain := context.WithCancel(context.Background())
	defer cancelDrain()

	var adapters []llm.ProviderAdapter
	if cfg.DeepSeekAPIKey != "" {
		adapters = append(adapters, llm.NewDeepSeekAdapter(cfg.DeepSeekBaseURL, cfg.DeepSeekAPIKey))
	} else {
		logger.Warn("DEEPSEEK_API_KEY is not set; /v1/llm/* will return 503")
	}
	llmRegistry := llm.NewRegistry(cfg.ModelPricingOverrides, adapters...)
	llmProxy := llm.NewProxy(llm.ProxyOptions{
		Registry:     llmRegistry,
		Credits:      creditsSvc,
		HTTPClient:   llm.NewStreamingHTTPClient(),
		DrainContext: drainCtx,
		Logger:       logger,
	})

	llmTokens := crypto.NewLLMTokenManager(cfg.KeyRing, crypto.DefaultLLMTokenTTL)
	authHandlers := httpapi.NewAuthHandlers(cfg, supaClient, sessMgr, logger).
		WithCreditsGranter(creditsSvc).
		WithLLMTokenManager(llmTokens)
	creditsHandlers := httpapi.NewCreditsHandlers(creditsSvc, logger)
	llmHandlers := httpapi.NewLLMHandlers(llmProxy)
	var syncHandlers *httpapi.SyncHandlers
	if syncSvc != nil {
		syncHandlers = httpapi.NewSyncHandlers(syncSvc, logger)
	} else {
		syncHandlers = httpapi.NewSyncHandlers(nil, logger)
	}

	router := httpapi.NewRouter(httpapi.RouterOptions{
		Config:    cfg,
		Auth:      authHandlers,
		Credits:   creditsHandlers,
		LLM:       llmHandlers,
		Sync:      syncHandlers,
		LLMTokens: llmTokens,
		ReadinessChecks: []httpapi.ReadinessCheck{
			pool.Ping,
			verifier.Ready,
		},
		Logger: logger,
	})

	srv := &http.Server{
		Addr:              fmt.Sprintf(":%d", cfg.Port),
		Handler:           router,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("spherse cloud server listening", "addr", srv.Addr, "env", cfg.CloudEnv, "log_level", cfg.LogLevel.String(), "db_max_conns", cfg.DBMaxConns)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	waitAll := func() {
		cancelGC()
		sessMgr.WaitBackground()
		creditsSvc.WaitBackground()
		if syncSvc != nil {
			syncSvc.WaitBackground()
		}
		llmProxy.WaitBackground()
	}

	select {
	case err := <-errCh:
		cancelDrain()
		waitAll()
		return err
	case <-rootCtx.Done():
		logger.Info("shutting down cloud server")
		cancelDrain()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		shutdownErr := srv.Shutdown(shutdownCtx)
		waitAll()
		return shutdownErr
	}
}
