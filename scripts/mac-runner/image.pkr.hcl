packer {
  required_plugins {
    tart = {
      version = "= 1.21.0"
      source  = "github.com/cirruslabs/tart"
    }
  }
}

variable "base_image" {
  type    = string
  default = "ghcr.io/cirruslabs/macos-tahoe-base@sha256:f747a1980f560701c3f91ea5559371df4d12d2ff78a4b0bf34ba2d48135bb51a"
}

variable "vm_name" {
  type    = string
  default = "pikibun-ci"
}

variable "disk_size_gb" {
  type    = number
  default = 100
}

variable "runner_version" {
  type    = string
  default = "2.339.1"
}

variable "runner_sha256" {
  type    = string
  default = "7858ee3f0b31047857e4d2a5ab1858ac57dc585152033cc3c806434376826962"
}

variable "node_version" {
  type    = string
  default = "24.24.0"
}

variable "node_sha256" {
  type    = string
  default = "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14"
}

variable "pnpm_version" {
  type    = string
  default = "10.32.1"
}

source "tart-cli" "ci" {
  vm_base_name = var.base_image
  vm_name      = var.vm_name
  cpu_count    = 4
  memory_gb    = 8
  disk_size_gb = var.disk_size_gb
  headless     = true
  ssh_username = "admin"
  ssh_password = "admin"
  ssh_timeout  = "180s"
}

build {
  sources = ["source.tart-cli.ci"]

  provisioner "shell" {
    inline = ["rm -rf /tmp/pikibun-guest", "mkdir -p /tmp/pikibun-guest"]
  }

  provisioner "file" {
    source      = "${path.root}/guest/"
    destination = "/tmp/pikibun-guest"
  }

  provisioner "shell" {
    environment_vars = [
      "RUNNER_VERSION=${var.runner_version}",
      "RUNNER_SHA256=${var.runner_sha256}",
      "NODE_VERSION=${var.node_version}",
      "NODE_SHA256=${var.node_sha256}",
      "PNPM_VERSION=${var.pnpm_version}",
    ]
    inline = ["bash /tmp/pikibun-guest/setup.sh"]
  }
}
