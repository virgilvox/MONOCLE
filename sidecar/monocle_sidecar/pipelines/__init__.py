"""Recipes as cached stages: each stage's output is stored under a key built
from its name, code version, parameters, and inputs, so a rerun only redoes the
stages whose key changed."""
