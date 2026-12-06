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

	"github.com/mengrru/Spherse/services/cloud/internal/config"
	"github.com/mengrru/Spherse/services/cloud/internal/db"
	"github.com/mengrru/Spherse/services/cloud/internal/httpapi"
	"github.com/mengrru/Spherse/services/cloud/internal/session"
	"github.com/mengrru/Spherse/services/cloud/internal/supabase"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	if err := run(logger); err != nil {
		logger.Error("cloud service exited with error", "err", err)
		os.Exit(1)
	}
}

func run(logger *slog.Logger) error {
	cfg, err := config.LoadFromEnv()
	if err != nil {
		return fmt.Errorf("load config: %w", err)
	}

	rootCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	pool, err := db.NewPool(rootCtx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	if cfg.AutoMigrate {
		migPool := pool
		if cfg.MigrationDatabaseURL != cfg.DatabaseURL {
			migPool, err = db.NewPool(rootCtx, cfg.MigrationDatabaseURL)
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

	httpClient := &http.Client{Timeout: 10 * time.Second}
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
	gcCtx, cancelGC := context.WithCancel(rootCtx)
	sessMgr.StartGC(gcCtx)

	authHandlers := httpapi.NewAuthHandlers(cfg, supaClient, sessMgr, logger)
	router := httpapi.NewRouter(httpapi.RouterOptions{
		Config: cfg,
		Auth:   authHandlers,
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
		logger.Info("spherse cloud server listening", "addr", srv.Addr, "env", cfg.CloudEnv)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		cancelGC()
		sessMgr.WaitBackground()
		return err
	case <-rootCtx.Done():
		logger.Info("shutting down cloud server")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		shutdownErr := srv.Shutdown(shutdownCtx)
		cancelGC()
		sessMgr.WaitBackground()
		return shutdownErr
	}
}
