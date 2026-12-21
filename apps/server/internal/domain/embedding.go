package domain

import (
	"context"
	"encoding/binary"
	"math"
	"sort"
)

const (
	// DefaultRRFK is the standard Reciprocal Rank Fusion smoothing constant.
	DefaultRRFK = 60.0
	// MinSemanticCosineFloor filters weak/unrelated vector neighbors before fusion.
	MinSemanticCosineFloor = 0.25
	// SufficientSemanticCosine is the minimum top cosine score for semantic-only signal sufficiency.
	SufficientSemanticCosine = 0.45
)

// Embedder abstracts a local embedding provider (e.g. Ollama or llama-server on 127.0.0.1).
// Implementations must degrade gracefully (Available=false) when no local model server is running.
type Embedder interface {
	ModelID() string
	Dimensions() int
	Available(ctx context.Context) bool
	EmbedBatch(ctx context.Context, texts []string) ([][]float32, error)
}

// NormalizeL2 returns a unit-length copy of v so cosine similarity reduces to a fast dot product.
func NormalizeL2(v []float32) []float32 {
	if len(v) == 0 {
		return nil
	}
	var sum float64
	for _, x := range v {
		sum += float64(x) * float64(x)
	}
	if sum <= 0 || math.IsNaN(sum) || math.IsInf(sum, 0) {
		return make([]float32, len(v))
	}
	inv := float32(1.0 / math.Sqrt(sum))
	out := make([]float32, len(v))
	for i, x := range v {
		out[i] = x * inv
	}
	return out
}

// EncodeVectorLE serializes a float32 slice as little-endian bytes for SQLite BLOB storage.
func EncodeVectorLE(v []float32) []byte {
	buf := make([]byte, len(v)*4)
	for i, x := range v {
		binary.LittleEndian.PutUint32(buf[i*4:], math.Float32bits(x))
	}
	return buf
}

// DecodeVectorLE deserializes little-endian float32 bytes from SQLite BLOB storage.
func DecodeVectorLE(raw []byte) []float32 {
	if len(raw) == 0 || len(raw)%4 != 0 {
		return nil
	}
	n := len(raw) / 4
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		out[i] = math.Float32frombits(binary.LittleEndian.Uint32(raw[i*4:]))
	}
	return out
}

// DotProduct computes inner product between two equal-length float32 vectors.
// For L2-normalized vectors this equals cosine similarity in [-1, 1].
func DotProduct(a, b []float32) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var sum float64
	for i := range a {
		sum += float64(a[i]) * float64(b[i])
	}
	if math.IsNaN(sum) || math.IsInf(sum, 0) {
		return 0
	}
	return sum
}

// RRFList is a single ranked retrieval channel (e.g. "bm25", "semantic", "graph").
type RRFList struct {
	Channel string
	Weight  float64
	IDs     []string // ordered best-first (rank 1 = index 0)
}

// RRFCandidate holds the fused Reciprocal Rank Fusion score and contributing channels.
type RRFCandidate struct {
	ID      string
	Score   float64
	Signals []string
}

// ReciprocalRankFusion merges multiple heterogeneously-scored ranked lists using:
//
//	RRF(d) = sum_{r in R} weight_r / (k + rank_r(d))
//
// Results are ordered descending by Score with deterministic ID tie-breaking.
func ReciprocalRankFusion(k float64, lists ...RRFList) []RRFCandidate {
	if k <= 0 {
		k = DefaultRRFK
	}
	type acc struct {
		score   float64
		signals []string
		seenSig map[string]bool
	}
	byID := map[string]*acc{}
	for _, list := range lists {
		weight := list.Weight
		if weight <= 0 {
			weight = 1.0
		}
		seenInList := map[string]bool{}
		rank := 0
		for _, id := range list.IDs {
			if id == "" || seenInList[id] {
				continue
			}
			seenInList[id] = true
			rank++
			entry, ok := byID[id]
			if !ok {
				entry = &acc{seenSig: map[string]bool{}}
				byID[id] = entry
			}
			entry.score += weight / (k + float64(rank))
			if list.Channel != "" && !entry.seenSig[list.Channel] {
				entry.seenSig[list.Channel] = true
				entry.signals = append(entry.signals, list.Channel)
			}
		}
	}

	out := make([]RRFCandidate, 0, len(byID))
	for id, entry := range byID {
		out = append(out, RRFCandidate{
			ID:      id,
			Score:   entry.score,
			Signals: entry.signals,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Score != out[j].Score {
			return out[i].Score > out[j].Score
		}
		return out[i].ID < out[j].ID
	})
	return out
}
