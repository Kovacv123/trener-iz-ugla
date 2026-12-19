# Trener iz ugla

Video-analiza kik-boks tehnike u pregledaču: prati položaj tela preko kamere (uživo) ili na snimku i pokazuje
gde pada gard, koji udarac nije završen i šta vežbati.

- Otvori `index.html` preko **https** adrese (npr. GitHub Pages). Kamera u pregledaču radi samo preko https.
- Sve se obrađuje na uređaju: slika sa kamere i snimci se nikud ne šalju.
- Praćenje tela: MediaPipe Pose (Google, Apache-2.0). Model i wasm su u `models/` i `vendor/`.
