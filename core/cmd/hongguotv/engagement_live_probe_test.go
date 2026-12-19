package main

import (
	"context"
	"os"
	"testing"
	"time"
)

// Opt-in anonymous read of the active player-batch statistics path.
func TestLiveEngagementSchema(t *testing.T) {
	if os.Getenv("HONGGUO_ENGAGEMENT_PROBE") != "1" {
		t.Skip("anonymous engagement read probe")
	}
	c := newHongguoClient()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	const seriesID = "7690163276214176792"
	detail, err := c.SeriesDetail(ctx, seriesID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.VidList) == 0 {
		t.Fatal("live series has no episodes")
	}
	stats, err := c.playerSeriesEngagement(ctx, seriesID, detail.VidList[0])
	if err != nil {
		t.Fatal(err)
	}
	if stats.Likes == nil || stats.Favorites == nil || stats.Comments == nil {
		t.Fatalf("player batch returned incomplete counters: %+v", stats)
	}
	t.Logf("player batch counters likes=%d favorites=%d comments=%d", *stats.Likes, *stats.Favorites, *stats.Comments)
}
