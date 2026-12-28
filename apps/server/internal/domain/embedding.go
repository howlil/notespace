package domain

import (
	"context"
	"encoding/binary"
	"math"
	"sort"
	"strings"
)

const (
	// DefaultRRFK is the standard Reciprocal Rank Fusion smoothing constant.
	DefaultRRFK = 60.0
	// MinSemanticCosineFloor filters weak/unrelated vector neighbors before fusion.
	MinSemanticCosineFloor = 0.25
	// SufficientSemanticCosine is the minimum top cosine score for semantic-only signal sufficiency.
	SufficientSemanticCosine = 0.45
	// DefaultSemanticMarginOverMedian guards against high-baseline anisotropic embedding spaces.
	DefaultSemanticMarginOverMedian = 0.05
)

// EmbeddingProfile holds model-family-specific instruction prefixes and calibrated cosine thresholds.
type EmbeddingProfile struct {
	QueryPrefix         string
	DocumentPrefix      string
	MinCosineFloor      float64
	SufficientCosine    float64
	MinMarginOverMedian float64
}

// EmbeddingProfileForModel selects instruction prefixes and calibrated cosine bounds based on
// the embedding model family (supporting bilingual models such as bge-m3 and multilingual-e5).
func EmbeddingProfileForModel(modelID string) EmbeddingProfile {
	lower := strings.ToLower(strings.TrimSpace(modelID))
	switch {
	case strings.Contains(lower, "nomic-embed"):
		return EmbeddingProfile{
			QueryPrefix:         "search_query: ",
			DocumentPrefix:      "search_document: ",
			MinCosineFloor:      0.25,
			SufficientCosine:    0.45,
			MinMarginOverMedian: 0.05,
		}
	case strings.Contains(lower, "e5"):
		return EmbeddingProfile{
			QueryPrefix:         "query: ",
			DocumentPrefix:      "passage: ",
			MinCosineFloor:      0.30,
			SufficientCosine:    0.55,
			MinMarginOverMedian: 0.06,
		}
	case strings.Contains(lower, "bge-m3") || strings.Contains(lower, "bge-"):
		return EmbeddingProfile{
			MinCosineFloor:      0.28,
			SufficientCosine:    0.48,
			MinMarginOverMedian: 0.06,
		}
	default:
		return EmbeddingProfile{
			MinCosineFloor:      MinSemanticCosineFloor,
			SufficientCosine:    SufficientSemanticCosine,
			MinMarginOverMedian: DefaultSemanticMarginOverMedian,
		}
	}
}

// IsSemanticSignalSufficient checks both absolute cosine strength and, when enough scope chunks
// exist, relative separation above the scope median so anisotropic models cannot bypass abstention.
func IsSemanticSignalSufficient(topSim, medianSim float64, sampleCount int, profile EmbeddingProfile) bool {
	if topSim < profile.SufficientCosine {
		return false
	}
	if sampleCount >= 6 && profile.MinMarginOverMedian > 0 {
		if topSim-medianSim < profile.MinMarginOverMedian {
			return false
		}
	}
	return true
}

// QuantizeVectorInt8 symmetrically quantizes an L2-normalized float32 vector to int8 + scale
// for 4x smaller RAM footprint and faster coarse screening on large libraries.
func QuantizeVectorInt8(v []float32) ([]int8, float32) {
	if len(v) == 0 {
		return nil, 0
	}
	var maxAbs float32
	for _, x := range v {
		if ax := float32(math.Abs(float64(x))); ax > maxAbs {
			maxAbs = ax
		}
	}
	if maxAbs == 0 {
		return make([]int8, len(v)), 0
	}
	scale := maxAbs / 127.0
	invScale := 127.0 / maxAbs
	out := make([]int8, len(v))
	for i, x := range v {
		q := int(math.Round(float64(x * invScale)))
		if q > 127 {
			q = 127
		} else if q < -127 {
			q = -127
		}
		out[i] = int8(q)
	}
	return out, scale
}

// DotProductInt8 estimates the dot product between two quantized int8 vectors.
func DotProductInt8(a []int8, aScale float32, b []int8, bScale float32) float64 {
	n := len(a)
	if n == 0 || n != len(b) || aScale == 0 || bScale == 0 {
		return 0
	}
	var acc0, acc1, acc2, acc3 int64
	i := 0
	for ; i+3 < n; i += 4 {
		acc0 += int64(a[i]) * int64(b[i])
		acc1 += int64(a[i+1]) * int64(b[i+1])
		acc2 += int64(a[i+2]) * int64(b[i+2])
		acc3 += int64(a[i+3]) * int64(b[i+3])
	}
	acc := acc0 + acc1 + acc2 + acc3
	for ; i < n; i++ {
		acc += int64(a[i]) * int64(b[i])
	}
	return float64(acc) * float64(aScale) * float64(bScale)
}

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
