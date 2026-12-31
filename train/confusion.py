"""Rebuild the multi-label confusion matrices from any saved predictions file. No model or images needed.

Usage: python confusion.py <predictions.csv> [out.json]
"""
import sys
import protocol as P

if __name__ == "__main__":
    s = P.summarise(P.read_predictions(sys.argv[1]))
    P.show(s)
    if len(sys.argv) > 2:
        P.dump(sys.argv[2], s)
