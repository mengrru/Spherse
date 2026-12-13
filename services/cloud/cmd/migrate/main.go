package main

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/db"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	if err := run(logger); err != nil {
		logger.Error("cloud database migration failed", "err", err)
		os.Exit(1)
	}
	logger.Info("cloud database migrations applied successfully")
}

func run(logger *slog.Logger) error {
	dsn := strings.TrimSpace(os.Getenv("MIGRATION_DATABASE_URL"))
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("DATABASE_URL"))
	}
	if dsn == "" {
		return errors.New("MIGRATION_DATABASE_URL or DATABASE_URL is required")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	pool, err := db.NewPoolWithMaxConns(ctx, dsn, 2)
	if err != nil {
		return err
	}
	defer pool.Close()

	logger.Info("running cloud database migrations")
	return db.Migrate(ctx, pool)
}
