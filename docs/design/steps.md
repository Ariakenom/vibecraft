# What each era takes

Generated from `src/defs.rs` and the map generators: don't edit it. After
changing a cost, a producer, a house or a map, run

    VC_WRITE=1 cargo test --release steps_report

and `git diff docs/design/steps.md` shows what the change does to each step.
(A plain `cargo test` fails while this file is out of date.)

One player from an empty start, nothing torn down on the way, every deposit
found, no soldiers: the fewest new buildings for each step
(`econ::road_map`; the game's Eras screen shows the same from the player's
own town). Each step is 10 houses filled with every good they can use, some of
them of the houses' own era (`house_own_goods`), then upgraded.

| To reach | Houses | New buildings | Buildings in all | Workers needed | People | At work |
|---|---|--:|--:|--:|--:|--:|
| Medieval | 10 Cottage | 22 | 22 | 23 | 64 | 35% |
| Gunpowder | 10 Townhouse | 21 | 43 | 54 | 104 | 51% |
| Industrial | 10 Tenement | 8 | 51 | 66 | 144 | 45% |
| Modern | 10 Apartment | 5 | 56 | 80 | 184 | 43% |
| Atomic | 10 TowerBlock | 4 | 60 | 96 | 224 | 42% |

## Medieval: 10 Cottage

- Each house holds 2 wood, 1 stone.
- 10 of each good: grain, fish, meat.
- Workers: 23 needed, 64 people, 41 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| FishingBoat | 0 | 4 | 1 | 1 wood | nothing | 3 fish |
| Farm | 0 | 5 | 1 | 1 wood | nothing | 2 grain |
| LumberCamp | 0 | 5 | 1 | nothing | nothing | 8 wood |
| Quarry | 0 | 2 | 2 | 2 wood | nothing | 6 stone |
| Dock | 0 | 1 | 0 | 2 wood | nothing | nothing |
| HuntingLodge | 0 | 5 | 1 | 1 wood | nothing | 2 meat |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 42 | 40 | 2 |
| Stone | 13 | 10 | 3 |
| Grain | 11 | 10 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 1 | 0 | 1 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Forest | 5 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Stone | 2 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Game | 5 | 9–11 tiles | 25–30 tiles | 25–30 tiles | 23–33 tiles |
| Fish | 4 | 19–20 tiles | 25–25 tiles | 8–29 tiles | 12–31 tiles |

## Gunpowder: 10 Townhouse

- Each house holds 2 wood, 2 stone, 2 brick.
- 10 of each good: grain, fish, meat, bread, clothes.
- Of those, of the Medieval era's own: bread, clothes (at least 2).
- Workers: 54 needed, 104 people, 50 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| Farm | 5 | 3 | 1 | 1 wood | nothing | 2 grain |
| Quarry | 2 | 4 | 2 | 2 wood | nothing | 6 stone |
| SheepFarm | 0 | 2 | 1 | 1 wood | nothing | 4 wool |
| Brickworks | 0 | 4 | 2 | 2 stone | nothing | 6 brick |
| Bakery | 0 | 3 | 1 | 1 wood, 1 stone | 2 grain | 4 bread |
| Weaver | 0 | 3 | 1 | 2 wood | 2 wool | 4 clothes |
| Sawmill | 0 | 2 | 2 | 2 stone, 1 brick | nothing | 16 wood |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 74 | 62 | 12 |
| Stone | 37 | 35 | 2 |
| Grain | 17 | 16 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 1 | 0 | 1 |
| Wool | 8 | 6 | 2 |
| Brick | 24 | 22 | 2 |
| Bread | 12 | 10 | 2 |
| Clothes | 12 | 10 | 2 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Forest | 2 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Stone | 4 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Clay | 4 | 11–25 tiles | 38–59 tiles | 23–38 tiles | 28–59 tiles |
| Hills | 2 | 17–24 tiles | 33–57 tiles | 22–50 tiles | 34–63 tiles |

## Industrial: 10 Tenement

- Each house holds 2 wood, 2 stone, 4 brick.
- 10 of each good: grain, fish, meat, bread, clothes, furniture, books.
- Of those, of the Gunpowder era's own: furniture, books (at least 2).
- Workers: 66 needed, 144 people, 78 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| Carpenter | 0 | 2 | 1 | 1 wood, 1 brick | 2 wood | 6 furniture |
| Printer | 0 | 2 | 1 | 1 stone, 2 brick | 2 wood | 6 books |
| Sawmill | 2 | 1 | 2 | 2 stone, 1 brick | nothing | 16 wood |
| Stoneworks | 0 | 1 | 2 | 3 wood | nothing | 14 stone |
| Kiln | 0 | 2 | 2 | 4 stone | nothing | 20 brick |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 90 | 75 | 15 |
| Stone | 51 | 47 | 4 |
| Grain | 17 | 16 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 1 | 0 | 1 |
| Wool | 8 | 6 | 2 |
| Brick | 64 | 49 | 15 |
| Bread | 12 | 10 | 2 |
| Clothes | 12 | 10 | 2 |
| Furniture | 12 | 10 | 2 |
| Books | 12 | 10 | 2 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Forest | 1 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Stone | 1 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Clay | 2 | 11–25 tiles | 38–59 tiles | 23–38 tiles | 28–59 tiles |

## Modern: 10 Apartment

- Each house holds 1 wood, 2 stone, 3 brick, 2 steel.
- 10 of each good: grain, fish, meat, bread, clothes, furniture, books, heating, newspapers.
- Of those, of the Industrial era's own: heating, newspapers (at least 2).
- Workers: 80 needed, 184 people, 104 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| IronMine | 0 | 1 | 2 | 2 wood | nothing | 8 iron |
| CoalMine | 0 | 1 | 3 | 2 wood, 1 brick | nothing | 16 coal |
| SteelMill | 0 | 1 | 4 | 2 stone, 3 brick | 4 iron, 4 coal | 30 steel |
| CoalYard | 0 | 1 | 2 | 1 wood, 1 brick | 2 coal | 10 heating |
| Press | 0 | 1 | 3 | 2 brick, 1 steel | 2 wood | 10 newspapers |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 90 | 72 | 18 |
| Stone | 51 | 49 | 2 |
| Grain | 17 | 16 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 1 | 0 | 1 |
| Wool | 8 | 6 | 2 |
| Iron | 8 | 4 | 4 |
| Brick | 64 | 46 | 18 |
| Bread | 12 | 10 | 2 |
| Clothes | 12 | 10 | 2 |
| Furniture | 12 | 10 | 2 |
| Books | 12 | 10 | 2 |
| Coal | 16 | 6 | 10 |
| Steel | 30 | 21 | 9 |
| Heating | 10 | 10 | 0 |
| Newspapers | 10 | 10 | 0 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Iron | 1 | 16–21 tiles | 33–60 tiles | 24–45 tiles | 30–52 tiles |
| Coal | 1 | 12–36 tiles | 85–92 tiles (none by land on 1 of 6 maps) | 35–61 tiles (none by land on 2 of 6 maps) | 39–81 tiles |

## Atomic: 10 TowerBlock

- Each house holds 2 stone, 2 brick, 3 steel, 1 aluminum.
- 10 of each good: grain, fish, meat, bread, clothes, furniture, books, heating, newspapers, electricity, radios.
- Of those, of the Modern era's own: electricity, radios (at least 2).
- Workers: 96 needed, 224 people, 128 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| SteelMill | 1 | 1 | 4 | 2 stone, 3 brick | 4 iron, 4 coal | 30 steel |
| BauxiteMine | 0 | 1 | 4 | 1 wood, 1 steel | nothing | 12 aluminum |
| PowerPlant | 0 | 1 | 4 | 3 brick, 2 steel | 2 coal | 16 electricity |
| RadioFactory | 0 | 1 | 4 | 2 brick, 1 steel | 1 steel, 1 electricity | 10 radios |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 90 | 63 | 27 |
| Stone | 51 | 51 | 0 |
| Grain | 17 | 16 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 1 | 0 | 1 |
| Wool | 8 | 6 | 2 |
| Iron | 8 | 8 | 0 |
| Brick | 64 | 44 | 20 |
| Bread | 12 | 10 | 2 |
| Clothes | 12 | 10 | 2 |
| Furniture | 12 | 10 | 2 |
| Books | 12 | 10 | 2 |
| Coal | 16 | 12 | 4 |
| Steel | 60 | 36 | 24 |
| Heating | 10 | 10 | 0 |
| Newspapers | 10 | 10 | 0 |
| Electricity | 16 | 11 | 5 |
| Aluminum | 12 | 10 | 2 |
| Radios | 10 | 10 | 0 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Bauxite | 1 | 16–30 tiles | 127–131 tiles (none by land on 3 of 6 maps) | 49–65 tiles (none by land on 2 of 6 maps) | 43–86 tiles |
