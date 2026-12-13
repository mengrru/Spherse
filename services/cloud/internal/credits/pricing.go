package credits

import (
	"math"
	"math/big"
)

const (
	MicroCreditsPerCredit    int64 = 1_000_000
	TokensPerMillion         int64 = 1_000_000
	DefaultInitialGrantMicro int64 = 100 * MicroCreditsPerCredit
	CurrencyCredits                = "credits"
)

type Pricing struct {
	InputMissMicroPer1M int64
	InputHitMicroPer1M  int64
	OutputMicroPer1M    int64
}

type Usage struct {
	PromptTokens     int
	CacheHitTokens   int
	CacheMissTokens  int
	CompletionTokens int
}

var DefaultDeepSeekFlashPricing = Pricing{
	InputMissMicroPer1M: 200_000_000,
	InputHitMicroPer1M:  4_000_000,
	OutputMicroPer1M:    800_000_000,
}

func CalculateCostMicro(u Usage, p Pricing) int64 {
	hit := max(0, u.CacheHitTokens)
	miss := max(0, u.CacheMissTokens)
	out := max(0, u.CompletionTokens)

	cHit := ceilMulDiv(int64(hit), max(0, p.InputHitMicroPer1M), TokensPerMillion)
	cMiss := ceilMulDiv(int64(miss), max(0, p.InputMissMicroPer1M), TokensPerMillion)
	cOut := ceilMulDiv(int64(out), max(0, p.OutputMicroPer1M), TokensPerMillion)

	return saturatingAdd(saturatingAdd(cHit, cMiss), cOut)
}

func AffordableOutputTokens(budgetMicro int64, outputMicroPer1M int64) int {
	if budgetMicro <= 0 {
		return 0
	}
	if outputMicroPer1M <= 0 {
		return math.MaxInt32
	}
	num := new(big.Int).Mul(big.NewInt(budgetMicro), big.NewInt(TokensPerMillion))
	q := new(big.Int).Quo(num, big.NewInt(outputMicroPer1M))
	if !q.IsInt64() || q.Int64() > math.MaxInt32 {
		return math.MaxInt32
	}
	return int(q.Int64())
}

func ceilMulDiv(tokens, rate, denom int64) int64 {
	if tokens <= 0 || rate <= 0 || denom <= 0 {
		return 0
	}
	prod := new(big.Int).Mul(big.NewInt(tokens), big.NewInt(rate))
	d := big.NewInt(denom)
	q, r := new(big.Int).QuoRem(prod, d, new(big.Int))
	if r.Sign() > 0 {
		q.Add(q, big.NewInt(1))
	}
	if !q.IsInt64() {
		return math.MaxInt64
	}
	return q.Int64()
}

func saturatingAdd(a, b int64) int64 {
	if a > math.MaxInt64-b {
		return math.MaxInt64
	}
	return a + b
}
